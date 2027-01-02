import { featureFilter } from "@maplibre/maplibre-gl-style-spec";
import { classifyRings, VectorTile, type VectorTileFeature, type VectorTileLayer } from "@mapbox/vector-tile";
import type { FilterSpecification, Map as MaplibreMap } from "maplibre-gl";
import { PbfReader } from "pbf";
import type { TileFeature } from "../MeshLayer";
import { MercatorCoordinate } from "../mercator";
import type { DataMessage, DemData, DemView, MapView, TerrainView } from "./protocol";
import { borderOf, DEM_BORDER } from "./view";

const EXTENT = 8192;
const MAX_TILE_COORD = EXTENT * (1 - 1e-12);

type Coordinates = [number, number];
/** A feature of a tile as MapLibre hands it out. */
class Feature {
  readonly type = "Feature";
  readonly properties: Record<string, unknown>;
  private known?: TileFeature["geometry"];
  constructor(
    readonly source: VectorTileFeature,
    readonly tile: { z: number; x: number; y: number },
    readonly id: unknown,
  ) {
    this.properties = source.properties;
  }

  get geometry(): TileFeature["geometry"] {
    return (this.known ??= this.read());
  }

  private read(): TileFeature["geometry"] {
    const { extent, type } = this.source;
    const { z, x, y } = this.tile;
    const size = extent * 2 ** z;
    const [x0, y0] = [extent * x, extent * y];
    const place = (p: { x: number; y: number }): Coordinates => [
      ((p.x + x0) * 360) / size - 180,
      (360 / Math.PI) * Math.atan(Math.exp((1 - ((p.y + y0) * 2) / size) * Math.PI)) - 90,
    ];
    const lines = this.source.loadGeometry();
    if (type === 1) {
      const points = lines.map(([p]) => place(p));
      return points.length === 1 ? { type: "Point", coordinates: points[0] } : { type: "MultiPoint", coordinates: points };
    }
    if (type === 2) {
      const all = lines.map((line) => line.map(place));
      return all.length === 1 ? { type: "LineString", coordinates: all[0] } : { type: "MultiLineString", coordinates: all };
    }
    const polygons = classifyRings(lines).map((rings) => rings.map((ring) => ring.map(place)));
    return polygons.length === 1 ? { type: "Polygon", coordinates: polygons[0] } : { type: "MultiPolygon", coordinates: polygons };
  }
}

/** What a tile holds, and the features asked for so far: the tiles stay the same from one build to the next. */
export class TileData {
  private layers?: Record<string, VectorTileLayer>;
  private readonly all = new Map<string, Feature[]>();
  private readonly found = new Map<string, Feature[]>();
  constructor(
    private readonly buffer: ArrayBuffer,
    private readonly promoteId?: string | Record<string, string>,
  ) {}

  query(sourceLayer: string, filter: Filter, text: string, { z, x, y, overscaledZ }: { z: number; x: number; y: number; overscaledZ: number }): Feature[] {
    const key = `${sourceLayer}|${overscaledZ}|${text}`;
    let found = this.found.get(key);
    if (found) return found;
    found = this.featuresOf(sourceLayer, { z, x, y }).filter((feature) => filter(overscaledZ, feature));
    this.found.set(key, found);
    return found;
  }

  private featuresOf(sourceLayer: string, tile: { z: number; x: number; y: number }): Feature[] {
    let all = this.all.get(sourceLayer);
    if (all) return all;
    all = [];
    const layer = (this.layers ??= new VectorTile(new PbfReader(new Uint8Array(this.buffer))).layers)[sourceLayer];
    for (let i = 0; i < (layer?.length ?? 0); i++) {
      const feature = layer.feature(i);
      all.push(new Feature(feature, tile, this.idOf(feature, sourceLayer)));
    }
    this.all.set(sourceLayer, all);
    return all;
  }

  private idOf({ id, properties }: VectorTileFeature, sourceLayer: string): unknown {
    if (!this.promoteId) return id;
    const own = properties[typeof this.promoteId === "string" ? this.promoteId : this.promoteId[sourceLayer]];
    return typeof own === "boolean" ? Number(own) : own;
  }
}

type Filter = (zoom: number, feature: Feature) => boolean;

/** Heights at a place of a tile, as MapLibre takes them from its pixels. */
function heightIn({ stride, unpack: [r, g, b, shift], data }: DemData, x: number, y: number): number {
  const [cx, cy] = [Math.floor(x), Math.floor(y)];
  const at = (i: number) => {
    const v = data[i];
    return (v & 255) * r + ((v >> 8) & 255) * g + ((v >> 16) & 255) * b - shift;
  };
  const i = (cy + DEM_BORDER) * stride + cx + DEM_BORDER;
  const [tx, ty] = [x - cx, y - cy];
  return at(i) * (1 - tx) * (1 - ty) + at(i + 1) * tx * (1 - ty) + at(i + stride) * (1 - tx) * ty + at(i + stride + 1) * tx * ty;
}

/** The heights of one tile of the terrain, which may lie in a coarser tile of heights. */
class Sampler {
  private readonly scale: number;
  private readonly x: number;
  private readonly y: number;
  constructor(
    tile: { z: number; x: number; y: number },
    z: number,
    private readonly data: DemData,
  ) {
    const dim = data.stride - 2 * DEM_BORDER;
    const n = 2 ** (tile.z - z);
    this.scale = dim / (EXTENT * n);
    this.x = ((tile.x % n) / n) * dim - 0.5;
    this.y = ((tile.y % n) / n) * dim - 0.5;
  }

  /** At a place from 0 to 1 in the tile. */
  heightAt(x: number, y: number): number {
    const px = Math.min(x * EXTENT, MAX_TILE_COORD);
    const py = Math.min(y * EXTENT, MAX_TILE_COORD);
    return heightIn(this.data, px * this.scale + this.x, py * this.scale + this.y);
  }
}

/** What the layers ask a map for while they build, answered from a view of it. */
export class MirrorMap {
  readonly terrain: { getDrawnElevationForLngLat: (at: { lng: number; lat: number }) => number | undefined };
  private readonly drawn = new Map<string, Sampler | null>();
  private readonly others = new Map<string, Sampler>();

  constructor(
    private readonly view: MapView,
    private readonly tiles: Map<number, TileData>,
    dems: Map<number, DemData>,
    private readonly filters: Map<string, Filter>,
  ) {
    const { terrain } = view;
    const sampler = (tile: { z: number; x: number; y: number }, dem: DemView) => new Sampler(tile, dem.z, dems.get(dem.data)!);
    if (terrain) {
      for (const [key, tile, dem] of terrain.drawn) this.drawn.set(key, dem && sampler(tile, dem));
      for (const [key, dem] of terrain.others) {
        const [z, x, y] = key.split("/").map(Number);
        this.others.set(key, sampler({ z, x, y }, dem));
      }
    }
    this.terrain = { getDrawnElevationForLngLat: (at) => (terrain ? this.drawnAt(terrain, at) : undefined) };
  }

  private drawnAt({ zooms, scale }: TerrainView, at: { lng: number; lat: number }): number | undefined {
    const { x, y } = MercatorCoordinate.fromLngLat(at);
    if (y < 0 || y >= 1) return undefined;
    const wrap = Math.floor(x);
    for (const z of zooms) {
      const n = 2 ** z;
      const [sx, sy] = [(x - wrap) * n, y * n];
      const [tx, ty] = [Math.floor(sx), Math.floor(sy)];
      const sampler = this.drawn.get(`${wrap}/${z}/${tx}/${ty}`);
      if (sampler === undefined) continue;
      return sampler ? sampler.heightAt(sx - tx, sy - ty) * scale : undefined;
    }
    return undefined;
  }

  queryTerrainElevation(at: { lng: number; lat: number }): number | null {
    const { terrain } = this.view;
    if (!terrain) return null;
    const drawn = this.drawnAt(terrain, at);
    if (drawn !== undefined) return drawn;
    const { x, y } = MercatorCoordinate.fromLngLat(at);
    const z = terrain.otherSourceZoom;
    if (y < 0 || y >= 1 || z < 0) return 0;
    const n = 2 ** z;
    const [sx, sy] = [(x - Math.floor(x)) * n, y * n];
    const [tx, ty] = [Math.floor(sx), Math.floor(sy)];
    const sampler = this.others.get(`${z}/${tx}/${ty}`);
    return sampler ? sampler.heightAt(sx - tx, sy - ty) * terrain.scale : 0;
  }

  getSource(id: string) {
    return this.view.sources[id];
  }
  getCenter() {
    const [lng, lat] = this.view.center;
    return { lng, lat };
  }
  getZoom() {
    return this.view.zoom;
  }
  getTerrain() {
    return this.view.terrain;
  }
  getGlobalState() {
    return this.view.globalState;
  }
  areTilesLoaded() {
    return this.view.loaded;
  }
  coveringTiles() {
    return this.view.covering;
  }

  querySourceFeatures(source: string, { sourceLayer = "", filter }: { sourceLayer?: string; filter?: FilterSpecification }) {
    const text = JSON.stringify(filter);
    let passes = this.filters.get(text);
    if (!passes) {
      const compiled = featureFilter(filter as never, "filter");
      passes = (zoom, { source }) => {
        const { type, id, properties } = source;
        return compiled.filter({ zoom } as never, (compiled.needGeometry ? { type, id, properties, geometry: source.loadGeometry() } : source) as never);
      };
      this.filters.set(text, passes);
    }
    return (this.view.sources[source] ?? []).flatMap((tile) => this.tiles.get(tile.data)!.query(sourceLayer, passes, text, tile));
  }
}

/** Keeps what the messages bring, and gives the map as the last of them shows it. */
export class Mirror {
  private readonly tiles = new Map<number, TileData>();
  private readonly dems = new Map<number, DemData>();
  private readonly filters = new Map<string, Filter>();
  map?: MaplibreMap;

  take({ view, tiles, dems, borders }: DataMessage) {
    for (const { id, buffer, promoteId } of tiles) this.tiles.set(id, new TileData(buffer, promoteId));
    for (const { id, ...dem } of dems) this.dems.set(id, dem);
    for (const { id, border } of borders) {
      const { stride, data } = this.dems.get(id)!;
      borderOf(stride).forEach((i, k) => (data[i] = border[k]));
    }
    const named = new Set(Object.values(view.sources).flatMap((list) => list.map(({ data }) => data)));
    for (const [, , dem] of view.terrain?.drawn ?? []) if (dem) named.add(dem.data);
    for (const [, dem] of view.terrain?.others ?? []) named.add(dem.data);
    for (const kept of [this.tiles, this.dems]) for (const id of kept.keys()) if (!named.has(id)) kept.delete(id);
    this.map = new MirrorMap(view, new Map(this.tiles), this.dems, this.filters) as unknown as MaplibreMap;
  }
}
