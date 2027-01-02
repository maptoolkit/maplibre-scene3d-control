import type { Map as MaplibreMap } from "maplibre-gl";
import { DEM_BORDER } from "../worker/view";
import { MirrorMap, TileData } from "../worker/mirror";
import type { DemData, DemView, TerrainView, TileView } from "../worker/protocol";

/** A tile that is not part of the view. */
export interface FarWant {
  what: "lines" | "heights";
  source: string;
  z: number;
  x: number;
  y: number;
}
/** What came of it; without `data` there is none. */
export interface FarGift extends FarWant {
  data?: ArrayBuffer | ImageBitmap;
  promoteId?: string | Record<string, string>;
  /** See {@link DemData}. */
  unpack?: DemData["unpack"];
}
export type FarAsk = (wants: FarWant[]) => void;

/** The tiles in which a tunnel is followed to its ends: coarse, but the course of a long one is exact there. The heights are those MapLibre takes for them. */
export const FAR_ZOOM = 12;
const HEIGHT_ZOOM = 11;
/** So many tiles, heights included, are loaded for the ends of one view at most, and not many more kept: the longest tunnel there is takes about 15. */
const TILES_MAX = 60;
/** What the canvas of a browser that hides its pixels gives lies outside of these heights (m) somewhere. */
const [LOWEST, HIGHEST] = [-1000, 9000];
const CHECKS = 97;

/** The heights in an image, with the border that MapLibre gives them. `undefined` where the browser does not let us read it. */
function demOf(image: ImageBitmap, unpack: DemData["unpack"]): DemData | undefined {
  const { width: dim, height } = image;
  if (!dim || dim !== height || typeof OffscreenCanvas === "undefined") return undefined;
  const context = new OffscreenCanvas(dim, dim).getContext("2d", { willReadFrequently: true });
  if (!context) return undefined;
  context.drawImage(image, 0, 0);
  const pixels = new Uint32Array(context.getImageData(0, 0, dim, dim).data.buffer);
  const [r, g, b, shift] = unpack;
  for (let i = 0; i < pixels.length; i += CHECKS) {
    const v = pixels[i];
    const h = (v & 255) * r + ((v >> 8) & 255) * g + ((v >> 16) & 255) * b - shift;
    if (h < LOWEST || h > HIGHEST) return undefined;
  }
  const stride = dim + 2 * DEM_BORDER;
  const data = new Uint32Array(stride * stride);
  const inside = (i: number) => Math.min(dim - 1, Math.max(0, i - DEM_BORDER));
  for (let y = 0; y < stride; y++) {
    const row = inside(y) * dim;
    data.set(pixels.subarray(row, row + dim), y * stride + DEM_BORDER);
    for (const x of [0, 1, stride - 2, stride - 1]) data[y * stride + x] = pixels[row + inside(x)];
  }
  return { stride, unpack, data };
}

const keyOf = ({ what, source, z, x, y }: FarWant) => `${what}|${source}|${z}/${x}/${y}`;

/** Tiles beyond the view, in which a tunnel goes on that has no end in the view. */
export class FarTiles {
  private readonly known = new Map<string, TileData | DemData | undefined>();
  private readonly pending = new Set<string>();
  private asked = 0;
  /** Counts how often all that was asked for has come. */
  version = 0;

  constructor(private readonly ask: FarAsk) {}

  get isWaiting() {
    return this.pending.size > 0;
  }

  /** Sees to it that the tiles (of {@link FAR_ZOOM}) come, with their heights. `isNew`: for other ends than before. */
  want(source: string, terrain: string, tiles: { x: number; y: number }[], isNew = true) {
    if (isNew) {
      this.asked = 0;
      if (this.known.size > TILES_MAX && !this.pending.size) this.known.clear();
    }
    const d = FAR_ZOOM - HEIGHT_ZOOM;
    const wants = tiles
      .flatMap(({ x, y }): FarWant[] => [
        { what: "lines", source, z: FAR_ZOOM, x, y },
        { what: "heights", source: terrain, z: HEIGHT_ZOOM, x: x >> d, y: y >> d },
      ])
      .filter((want) => {
        const key = keyOf(want);
        if (this.known.has(key) || this.pending.has(key) || this.asked >= TILES_MAX) return false;
        this.asked++;
        this.pending.add(key);
        return true;
      });
    if (wants.length) this.ask(wants);
  }

  /** Whether that was the last one that was missing. */
  give(gift: FarGift): boolean {
    const key = keyOf(gift);
    if (!this.pending.delete(key)) return false;
    const { data, unpack, promoteId } = gift;
    if (data instanceof ArrayBuffer) this.known.set(key, new TileData(data, promoteId));
    else {
      this.known.set(key, data && unpack && demOf(data, unpack));
      data?.close();
    }
    if (this.pending.size) return false;
    this.version++;
    return true;
  }

  /** A map that shows all of the tiles there are, without exaggeration. */
  map(source: string, terrain: string, center: [number, number]): (MaplibreMap & Pick<MirrorMap, "terrain">) | undefined {
    const tiles = new Map<number, TileData>();
    const dems = new Map<number, DemData>();
    const list: TileView[] = [];
    const drawn: TerrainView["drawn"] = [];
    const d = FAR_ZOOM - HEIGHT_ZOOM;
    for (const [key, data] of this.known) {
      if (!(data instanceof TileData) || !key.startsWith(`lines|${source}|`)) continue;
      const [z, x, y] = key
        .slice(key.lastIndexOf("|") + 1)
        .split("/")
        .map(Number);
      const at = { z: HEIGHT_ZOOM, x: x >> d, y: y >> d };
      const dem = this.known.get(keyOf({ what: "heights", source: terrain, ...at })) as DemData | undefined;
      if (!dem) continue;
      const view: DemView = { ...at, data: dems.size };
      dems.set(view.data, dem);
      list.push({ z, x, y, overscaledZ: z, data: tiles.size });
      tiles.set(tiles.size, data);
      drawn.push([`0/${z}/${x}/${y}`, { z, x, y }, view]);
    }
    if (!list.length) return undefined;
    return new MirrorMap(
      {
        center,
        zoom: FAR_ZOOM,
        loaded: true,
        globalState: {},
        terrain: { source: terrain, exaggeration: 1, scale: 1, drawn, zooms: [FAR_ZOOM], otherZoom: -1, otherSourceZoom: -1, others: [] },
        covering: [],
        sources: { [source]: list },
      },
      tiles,
      dems,
      new Map(),
    ) as unknown as MaplibreMap & Pick<MirrorMap, "terrain">;
  }
}
