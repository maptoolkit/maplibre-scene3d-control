import type { Map as MaplibreMap } from "maplibre-gl";
import type { DataMessage, DemView, MapView, TerrainView, TileView } from "./protocol";

/** What this reads of MapLibre's internals. All of it is checked: where one is missing, the builds stay with the map. */
interface TileId {
  key: string;
  wrap: number;
  overscaledZ: number;
  canonical: { z: number; x: number; y: number };
}
interface Dem {
  stride: number;
  data: Uint32Array;
  getUnpackVector(): [number, number, number, number];
}
interface Tile {
  tileID: TileId;
  dem?: Dem;
  latestFeatureIndex?: { rawTileData?: ArrayBuffer | Uint8Array; encoding?: string; promoteId?: string | Record<string, string> } | null;
}
interface Manager {
  getRenderableIds(): string[];
  getTileByID(id: string): Tile | undefined;
}
interface Terrain {
  exaggeration: number;
  getCoverageIndex?: unknown;
  getDrawnElevationForLngLat?: unknown;
  tileManager?: {
    deltaZoom: number;
    maxzoom: number;
    getRenderableTiles(): (Tile | undefined)[];
    getSourceTile(id: TileId, searchForDEM?: boolean): Tile | undefined;
  };
}
interface Internals {
  style?: { tileManagers?: Record<string, Manager | undefined> };
  terrain?: Terrain | null;
  /** Of the map itself before 6.15. */
  transform?: Transform;
  _camera?: { transform?: Transform };
}
interface Transform {
  tileZoom: number;
  worldCoordinateHelper?: { worldFromLngLat(lng: number, lat: number): { x: number; y: number } };
}
const transformOf = ({ _camera, transform }: Internals) => _camera?.transform ?? transform;

/** Width of the border of a tile of heights. */
export const DEM_BORDER = 2;
/** A tile of a source is looked up in at most this many times as many tiles of heights to each side, as a power of two. */
const FINER_MAX = 5;

/** The places of the border in the pixels: rows first, then columns. */
export function borderOf(stride: number): number[] {
  const at: number[] = [];
  for (const line of [0, 1, stride - 2, stride - 1]) for (let i = 0; i < stride; i++) at.push(line * stride + i);
  for (const line of [0, 1, stride - 2, stride - 1]) for (let i = DEM_BORDER; i < stride - DEM_BORDER; i++) at.push(i * stride + line);
  return at;
}

/** Whether the map lays the world out as the worker does. */
function isMercator(internals: Internals) {
  const at = transformOf(internals)?.worldCoordinateHelper?.worldFromLngLat(90, 0);
  return !at || (at.x === 0.75 && Math.abs(at.y - 0.5) < 1e-9);
}

/** Looks at a map for the worker, and tells it only what it does not have yet. */
export class ViewReader {
  private numbers = 0;
  private readonly tiles = new Map<object, number>();
  private readonly dems = new Map<Dem, { id: number; border: Uint32Array }>();
  private borders = new Map<number, number[]>();

  /** `undefined` if this version of MapLibre keeps something in another way. */
  read(map: MaplibreMap, sources: string[]): DataMessage | undefined {
    const internals = map as unknown as Internals;
    const managers = internals.style?.tileManagers;
    if (!managers || !isMercator(internals)) return undefined;
    const message: Pick<DataMessage, "tiles" | "dems" | "borders"> = { tiles: [], dems: [], borders: [] };
    const seen = new Set<object>();

    const vector: MapView["sources"] = {};
    for (const source of new Set(sources)) {
      if (!map.getSource(source)) continue;
      const manager = managers[source];
      if (!manager?.getRenderableIds || !manager.getTileByID) return undefined;
      const list: TileView[] = (vector[source] = []);
      const known = new Set<string>();
      for (const id of manager.getRenderableIds()) {
        const tile = manager.getTileByID(id);
        if (!tile) continue;
        const { canonical, overscaledZ } = tile.tileID;
        const key = `${canonical.z}/${canonical.x}/${canonical.y}`;
        if (known.has(key)) continue;
        known.add(key);
        const index = tile.latestFeatureIndex;
        const raw = index?.rawTileData;
        if (!index || !raw) continue;
        if (index.encoding === "mlt") return undefined;
        seen.add(raw);
        let data = this.tiles.get(raw);
        if (data === undefined) {
          this.tiles.set(raw, (data = ++this.numbers));
          const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
          message.tiles.push({ id: data, buffer: bytes.slice().buffer, promoteId: index.promoteId });
        }
        list.push({ z: canonical.z, x: canonical.x, y: canonical.y, overscaledZ, data });
      }
    }

    const set = map.getTerrain();
    let terrain: TerrainView | null = null;
    if (set) {
      const read = this.terrain(
        internals,
        map.getSource(set.source) as { minzoom: number; maxzoom: number } | undefined,
        set,
        Object.values(vector).flat(),
        message,
        seen,
      );
      if (!read) return undefined;
      terrain = read;
    }
    for (const raw of this.tiles.keys()) if (!seen.has(raw)) this.tiles.delete(raw);
    for (const dem of this.dems.keys()) if (!seen.has(dem)) this.dems.delete(dem);
    const { lng, lat } = map.getCenter();
    const covering = (map.coveringTiles?.({ tileSize: 512 }) ?? []).map(({ canonical: { z, x, y }, overscaledZ }) => ({ canonical: { z, x, y }, overscaledZ }));
    return {
      type: "view",
      view: {
        center: [lng, lat],
        zoom: map.getZoom(),
        loaded: map.areTilesLoaded(),
        globalState: { ...map.getGlobalState?.() },
        terrain,
        covering,
        sources: vector,
      },
      ...message,
    };
  }

  private terrain(
    internals: Internals,
    source: { minzoom: number; maxzoom: number } | undefined,
    set: { source: string; exaggeration?: number },
    tiles: TileView[],
    message: Pick<DataMessage, "dems" | "borders">,
    seen: Set<object>,
  ): TerrainView | undefined {
    const { terrain } = internals;
    const transform = transformOf(internals);
    const manager = terrain?.tileManager;
    if (!terrain?.getCoverageIndex || !terrain.getDrawnElevationForLngLat || !manager?.getSourceTile || !manager.getRenderableTiles || !transform)
      return undefined;
    if (!source) return undefined;
    const demOf = (id: TileId): DemView | null => {
      const tile = manager.getSourceTile(id, true);
      if (!tile?.dem) return null;
      const { z, x, y } = tile.tileID.canonical;
      return { z, x, y, data: this.dem(tile.dem, message, seen) };
    };
    const drawn: TerrainView["drawn"] = [];
    const zooms = new Set<number>();
    let Id: (new (overscaledZ: number, wrap: number, z: number, x: number, y: number) => TileId) | undefined;
    for (const tile of manager.getRenderableTiles()) {
      if (!tile) continue;
      const { wrap, canonical } = tile.tileID;
      const { z, x, y } = canonical;
      zooms.add(z);
      Id ??= tile.tileID.constructor as unknown as typeof Id;
      drawn.push([`${wrap}/${z}/${x}/${y}`, { z, x, y }, demOf(tile.tileID)]);
    }
    // Beside the drawn tiles MapLibre asks those of one zoom.
    const otherZoom = Math.min(transform.tileZoom, manager.maxzoom);
    const otherSourceZoom = Math.min(otherZoom - manager.deltaZoom, source.maxzoom);
    const others: TerrainView["others"] = [];
    if (Id && otherSourceZoom >= source.minzoom) {
      const covered = new Set(drawn.filter(([, , dem]) => dem).map(([, { z, x, y }]) => `${z}/${x}/${y}`));
      const isCovered = (z: number, x: number, y: number) => {
        for (let d = 0; d <= z; d++) if (covered.has(`${z - d}/${x >> d}/${y >> d}`)) return true;
        return false;
      };
      const asked = new Set<string>();
      const ask = (z: number, x: number, y: number) => {
        const key = `${z}/${x}/${y}`;
        if (asked.has(key)) return;
        asked.add(key);
        if (isCovered(z, x, y)) return;
        if (z < otherSourceZoom) {
          for (let i = 0; i < 4; i++) ask(z + 1, x * 2 + (i & 1), y * 2 + (i >> 1));
          return;
        }
        const d = otherZoom - otherSourceZoom;
        const dem = demOf(new Id!(otherZoom, 0, otherZoom, x * 2 ** d, y * 2 ** d));
        if (dem) others.push([key, dem]);
      };
      for (const { z, x, y } of tiles) {
        const finer = otherSourceZoom - z;
        if (finer > FINER_MAX) continue;
        const coarser = Math.max(0, -finer);
        ask(z - coarser, x >> coarser, y >> coarser);
      }
    }
    return {
      source: set.source,
      exaggeration: set.exaggeration,
      scale: terrain.exaggeration,
      drawn,
      zooms: [...zooms].sort((a, b) => b - a),
      otherZoom,
      otherSourceZoom,
      others,
    };
  }

  private dem(dem: Dem, message: Pick<DataMessage, "dems" | "borders">, seen: Set<object>): number {
    const { stride, data } = dem;
    let at = this.borders.get(stride);
    if (!at) this.borders.set(stride, (at = borderOf(stride)));
    const known = this.dems.get(dem);
    if (known && seen.has(dem)) return known.id;
    seen.add(dem);
    // The border changes when a neighbour loads.
    if (known) {
      if (at.some((i, k) => data[i] !== known.border[k])) {
        known.border = Uint32Array.from(at, (i) => data[i]);
        message.borders.push({ id: known.id, border: known.border.slice() });
      }
      return known.id;
    }
    const id = ++this.numbers;
    this.dems.set(dem, { id, border: Uint32Array.from(at, (i) => data[i]) });
    message.dems.push({ id, stride, unpack: dem.getUnpackVector(), data: data.slice() });
    return id;
  }
}
