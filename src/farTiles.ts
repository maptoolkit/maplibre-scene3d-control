import type { Map as MaplibreMap } from "maplibre-gl";
import type { FarGift, FarWant } from "./tunnels/far";

/** What of MapLibre's sources and inner parts this needs. */
interface TiledSource {
  tiles?: string[];
  scheme?: string;
  minzoom?: number;
  maxzoom?: number;
  promoteId?: string | Record<string, string>;
  encoding?: string;
  redFactor?: number;
  greenFactor?: number;
  blueFactor?: number;
  baseShift?: number;
}
interface Requests {
  _requestManager?: { transformRequest?: (url: string, type: "Tile") => MaybePromise<RequestInit & { url: string }> };
}
type MaybePromise<T> = T | Promise<T>;

/** How the channels of an image make a height, see `DemData`. */
function unpackOf({ encoding, redFactor = 1, greenFactor = 1, blueFactor = 1, baseShift = 0 }: TiledSource): [number, number, number, number] {
  if (encoding === "terrarium") return [256, 1, 1 / 256, 32768];
  if (encoding === "custom") return [redFactor, greenFactor, blueFactor, baseShift];
  return [6553.6, 25.6, 0.1, 10000];
}

/** Loads a tile of one of the map's sources that is not in view, the way MapLibre would ask for it. */
export async function loadFar(map: MaplibreMap, want: FarWant): Promise<FarGift> {
  const { what, source: id, z, x, y } = want;
  const source = map.getSource(id) as unknown as TiledSource | undefined;
  const { tiles, scheme, minzoom = 0, maxzoom = 22 } = source ?? {};
  if (!source || !tiles?.length || z < minzoom || z > maxzoom) return want;
  const row = scheme === "tms" ? 2 ** z - 1 - y : y;
  const url = tiles[(x + y) % tiles.length].replace(/{z}/g, String(z)).replace(/{x}/g, String(x)).replace(/{y}/g, String(row));
  try {
    const manager = (map as unknown as Requests)._requestManager;
    const { url: asked, headers, credentials, cache } = (await manager?.transformRequest?.(url, "Tile")) ?? { url };
    // Another protocol is one of the app's own, and another placeholder one that only MapLibre fills in.
    const at = new URL(asked, document.baseURI);
    if (!/^https?:$/.test(at.protocol) || /{\w+}/.test(asked)) return want;
    const response = await fetch(at.href, { headers, credentials: credentials ?? "same-origin", cache });
    if (!response.ok || response.status === 204) return want;
    if (what === "lines") return { ...want, data: await response.arrayBuffer(), promoteId: source.promoteId };
    const data = await createImageBitmap(await response.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
    return { ...want, data, unpack: unpackOf(source) };
  } catch {
    // Without it the tunnel stays level, as where there is no such tile.
    return want;
  }
}
