import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LngLat, MercatorCoordinate, type Map as MaplibreMap } from "maplibre-gl";
import { loadFar } from "../src/farTiles";
import type { Scope } from "../src/MeshLayer";
import { finish } from "../src/mesh";
import { FAR_ZOOM, FarTiles, type FarGift, type FarWant } from "../src/tunnels/far";
import { TunnelLayer } from "../src/tunnels/TunnelLayer";
import { buildTunnels, type Tunnel } from "../src/tunnels/tunnels";
import type { TunnelPiece } from "../src/tunnels/types";
import { tileOf } from "./tile";

const N = 2 ** FAR_ZOOM;
const [X, Y] = [2170, 1438];
const DIM = 64;
const UNPACK: FarGift["unpack"] = [1, 256, 65536, 0];

/** Heights of 1200 m, with a mountain of 2000 m where the middle of the tile of lines is. */
const image = { width: DIM, height: DIM, close: vi.fn() } as unknown as ImageBitmap;
const pixels = Uint32Array.from({ length: DIM * DIM }, (_, i) => (Math.abs((i % DIM) - 16) < 8 ? 2000 : 1200));

beforeEach(() => {
  vi.stubGlobal("OffscreenCanvas", class {
    getContext = () => ({ drawImage: () => {}, getImageData: () => ({ data: { buffer: pixels.slice().buffer } }) });
  }); // prettier-ignore
});
afterEach(() => void vi.unstubAllGlobals());

/** A tunnel through the mountain, whose ends are in the tile but not in the view. */
const raw = tileOf([{ properties: { type: "motorway", crossing: "tunnel" }, points: [[500, 2048], [3500, 2048]] }]); // prettier-ignore
const lines = (want: FarWant): FarGift => ({ ...want, data: raw.slice().buffer as ArrayBuffer });
const heights = (want: FarWant): FarGift => ({ ...want, data: image, unpack: UNPACK });
const giftOf = (want: FarWant) => (want.what === "lines" ? lines(want) : heights(want));

describe("FarTiles", () => {
  it("asks for each tile once, and counts when all of them have come", () => {
    const asked: FarWant[] = [];
    const far = new FarTiles((wants) => void asked.push(...wants));
    far.want("mtk", "dem", [{ x: X, y: Y }, { x: X, y: Y }, { x: X + 1, y: Y }]); // prettier-ignore
    expect(asked.map(({ what, z, x, y }) => `${what} ${z}/${x}/${y}`)).toEqual([
      `lines 12/${X}/${Y}`,
      `heights 11/${X / 2}/${Y / 2}`,
      `lines 12/${X + 1}/${Y}`,
    ]);
    expect(far.isWaiting).toBe(true);
    expect(far.give(giftOf(asked[0]))).toBe(false);
    expect(far.give(giftOf(asked[1]))).toBe(false);
    expect(far.version).toBe(0);
    // That one does not exist.
    expect(far.give(asked[2])).toBe(true);
    expect([far.version, far.isWaiting]).toEqual([1, false]);
    far.want("mtk", "dem", [{ x: X + 1, y: Y }]);
    expect(asked).toHaveLength(3);
    const { terrain } = far.map("mtk", "dem", [0, 0])!;
    const at = (x: number, y: number) => terrain.getDrawnElevationForLngLat(new MercatorCoordinate((X + x) / N, (Y + y) / N).toLngLat());
    expect([at(0.5, 0.5), at(0.1, 0.5), at(1.5, 0.5)].map((h) => h && Math.round(h))).toEqual([2000, 1200, undefined]);
  });
});

describe("a tunnel without an end in the view", () => {
  const [cx, cy] = [(X + 0.5) / N, (Y + 0.5) / N];
  const M = new MercatorCoordinate(cx, cy).meterInMercatorCoordinateUnits();
  const scope = {
    map: { getTerrain: () => ({ source: "dem" }), getCenter: () => new MercatorCoordinate(cx, cy).toLngLat() } as unknown as MaplibreMap,
    loaded: true,
    flat: false,
    toLocal: ([lng, lat]: number[]) => {
      const { x, y } = MercatorCoordinate.fromLngLat(new LngLat(lng, lat));
      return [(x - cx) / M, (cy - y) / M];
    },
    toLngLat: ([x, y]: number[]) => new MercatorCoordinate(cx + x * M, cy - y * M).toLngLat(),
    toMercator: ([x, y]: number[]) => [cx + x * M, cy - y * M],
    fromMercator: ([x, y]: number[]) => [(x - cx) / M, (cy - y) / M],
  } as unknown as Scope;
  /** The ground that has loaded, which rises from this height on. */
  const slope = (from: number) => (x: number) => from + (x + 300) / 10;
  type Inner = { recall: (scope: Scope) => never; lookBeyond: (tunnels: Tunnel[], scope: Scope, pieces: TunnelPiece[]) => Generator<void, boolean> };

  it("lies as its ends do, whatever ground has loaded", () => {
    const asked: FarWant[] = [];
    const layer = new TunnelLayer({ id: "t", source: "mtk", sourceLayer: "road", tileZoom: 14, kinds: ["motorway"], loadFar: (w) => void asked.push(...w) });
    const inner = layer as unknown as Inner;
    const piece = { points: [[-300, 0], [300, 0]], kind: "motorway", ramp: false, layer: -1, properties: {}, tileZoom: 14, open: [true, true] } as unknown as TunnelPiece; // prettier-ignore
    const solve = (ground: number) => buildTunnels([piece], slope(ground), inner.recall(scope));
    const heightsOf = (tunnels: Tunnel[]) => tunnels[0].stations.map(({ base }) => Math.round(base));
    expect(heightsOf(solve(1800))[0]).toBe(1793);
    expect(finish(inner.lookBeyond(solve(1800), scope, [piece]) as never)).toBe(false);
    expect(asked).toHaveLength(2);
    expect(layer.isIdle).toBe(false);
    for (const want of asked) layer.give(giftOf(want));
    expect(layer.isIdle).toBe(true);
    expect(finish(inner.lookBeyond(solve(1800), scope, [piece]) as never)).toBe(true);
    for (const ground of [1800, 1950]) for (const h of heightsOf(solve(ground))) expect(Math.abs(h - 1200)).toBeLessThan(10);
    // It is not followed again, and asks for nothing more.
    expect(finish(inner.lookBeyond(solve(1800), scope, [piece]) as never)).toBe(false);
    expect(asked).toHaveLength(2);
  });

  it("asks for nothing below level ground", () => {
    const loadFar = vi.fn<(wants: FarWant[]) => void>();
    const layer = new TunnelLayer({ id: "t", source: "mtk", sourceLayer: "road", tileZoom: 14, kinds: ["motorway"], loadFar });
    const piece = { points: [[-300, 0], [300, 0]], kind: "motorway", ramp: false, layer: -1, properties: {}, tileZoom: 14, open: [true, true] } as unknown as TunnelPiece; // prettier-ignore
    expect(
      finish(
        (layer as unknown as Inner).lookBeyond(
          buildTunnels([piece], (x) => 100 + x / 100),
          scope,
          [piece],
        ) as never,
      ),
    ).toBe(false);
    expect(loadFar).not.toHaveBeenCalled();
  });

  it("does so in coarse tiles too, where its line runs a little beside that of the finer ones", () => {
    const layer = new TunnelLayer({ id: "t", source: "mtk", sourceLayer: "road", tileZoom: 14, kinds: ["motorway"], loadFar: (w) => w.forEach((want) => setTimeout(() => layer.give(giftOf(want)))) }); // prettier-ignore
    const inner = layer as unknown as Inner & { recallEnds: (scope: Scope, pieces: TunnelPiece[]) => never };
    const piece = { points: [[-300, 20], [300, 15]], kind: "motorway", ramp: false, layer: -1, properties: {}, tileZoom: 10, open: [true, true] } as unknown as TunnelPiece; // prettier-ignore
    const solve = () => buildTunnels([piece], slope(1800), inner.recallEnds(scope, [piece]));
    const look = () => finish(inner.lookBeyond(solve(), scope, [piece]) as never);
    vi.useFakeTimers();
    expect(look()).toBe(false);
    vi.runAllTimers();
    vi.useRealTimers();
    expect(look()).toBe(true);
    for (const { base } of solve()[0].stations) expect(Math.abs(base - 1200)).toBeLessThan(10);
  });

  it("is not followed for ever where the tiles have no end of it", () => {
    let asked = 0;
    const far = new FarTiles((wants) => void (asked += wants.length));
    for (let x = 0; x < 200; x++) far.want("mtk", "dem", [{ x, y: 0 }], !x);
    expect(asked).toBe(60);
    far.want("mtk", "dem", [{ x: 500, y: 0 }], true);
    expect(asked).toBe(62);
  });
});

describe("loadFar", () => {
  const want: FarWant = { what: "lines", source: "mtk", z: 12, x: 1, y: 2 };
  const mapOf = (source: object, transformRequest?: (url: string) => object) =>
    ({ getSource: () => source, _requestManager: { transformRequest } }) as unknown as MaplibreMap;

  it("asks for a tile like MapLibre, with what the app adds to it", async () => {
    const fetched = vi.fn(async () => new Response(new Uint8Array([1, 2])));
    vi.stubGlobal("fetch", fetched);
    const map = mapOf({ tiles: ["https://a.test/{z}/{x}/{y}.pbf"], scheme: "tms", promoteId: "id" }, (url) => ({ url: `${url}?key=1`, headers: { a: "b" } }));
    const gift = await loadFar(map, want);
    expect(fetched).toHaveBeenCalledWith("https://a.test/12/1/4093.pbf?key=1", expect.objectContaining({ headers: { a: "b" } }));
    expect(gift).toMatchObject({ ...want, promoteId: "id" });
    expect((gift.data as ArrayBuffer).byteLength).toBe(2);
  });

  it("goes without a tile that it cannot get", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 }))); // prettier-ignore
    const tiles = ["https://a.test/{z}/{x}/{y}.pbf"];
    expect(await loadFar(mapOf({ tiles }), want)).toEqual(want);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await loadFar(mapOf({ tiles: ["pmtiles://a/{z}/{x}/{y}"] }), want)).toEqual(want);
    expect(await loadFar(mapOf({ tiles, maxzoom: 11 }), want)).toEqual(want);
    expect(await loadFar(mapOf({}), want)).toEqual(want);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
