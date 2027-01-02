import type { Map as MaplibreMap } from "maplibre-gl";
import { describe, expect, it, vi } from "vitest";
import { finish, GROW_UNIT, MeshBuilder, pack, PACKED_BYTES, QUAD, VERTEX_FLOATS } from "../src/mesh";
import type { RemoteDone } from "../src/MeshLayer";
import { RIBBON_FLOATS, StyleLines } from "../src/styleLines";
import { Builder } from "../src/worker/builder";
import { plain, RemoteBuilds, type Port, type RemoteLayer } from "../src/worker/client";
import { Mirror } from "../src/worker/mirror";
import type { First, FromWorker, ToWorker } from "../src/worker/protocol";
import { ViewReader } from "../src/worker/view";
import { EXTENT, tileOf } from "./tile";

const Z = 14;
const SIZE = 1 / 2 ** Z;
const [X, Y] = [8936, 5680];

/** A tile of heights: 100 m, with a valley 20 m deep across the middle. */
function dem() {
  const dim = 64;
  const stride = dim + 4;
  const data = new Uint32Array(stride * stride);
  for (let y = 0; y < stride; y++) for (let x = 0; x < stride; x++) data[y * stride + x] = Math.abs(x - stride / 2) < 6 ? 80 : 100;
  return { stride, data, getUnpackVector: () => [1, 256, 65536, 0] };
}

/** What the reader looks at in a map of MapLibre 6. */
function mapOf() {
  const raw = tileOf([
    { properties: { type: "motorway", crossing: "bridge", layer: 1 }, points: [[1500, 2000], [2000, 2010], [2600, 2000]] }, // prettier-ignore
    { properties: { type: "motorway" }, points: [[0, 2000], [1500, 2000]] }, // prettier-ignore
    { properties: { type: "motorway" }, points: [[2600, 2000], [4096, 2000]] }, // prettier-ignore
    // Its ends lie in the slopes: the deck goes on above the ways there.
    { properties: { type: "motorway", crossing: "bridge", layer: 1 }, points: [[1690, 3000], [2000, 3000], [2400, 3000]] }, // prettier-ignore
    { properties: { type: "motorway" }, points: [[0, 3000], [1690, 3000]] }, // prettier-ignore
    { properties: { type: "motorway" }, points: [[2400, 3000], [4096, 3000]] }, // prettier-ignore
  ]);
  class Id {
    key: string;
    canonical: { z: number; x: number; y: number };
    constructor(
      public overscaledZ: number,
      public wrap: number,
      z: number,
      x: number,
      y: number,
    ) {
      this.key = `${z}/${x}/${y}`;
      this.canonical = { z, x, y };
    }
  }
  const ids = ["a"];
  const tile = { tileID: new Id(Z, 0, Z, X, Y), latestFeatureIndex: { rawTileData: raw, encoding: "mvt" } };
  const heights = { tileID: new Id(Z, 0, Z, X, Y), dem: dem() };
  const listeners = new Map<string, Set<(e?: object) => void>>();
  const manager = { getRenderableIds: () => ids, getTileByID: () => tile };
  const map = {
    on: (type: string, f: () => void) => void listeners.set(type, (listeners.get(type) ?? new Set()).add(f)),
    off: (type: string, f: () => void) => void listeners.get(type)?.delete(f),
    fire: (type: string, e?: object) => listeners.get(type)?.forEach((f) => f(e)),
    style: { tileManagers: { mtk: manager } as Record<string, unknown> },
    _camera: { transform: { tileZoom: Z } },
    terrain: {
      exaggeration: 1,
      getCoverageIndex: () => ({}),
      getDrawnElevationForLngLat: () => 0,
      tileManager: { deltaZoom: 0, maxzoom: 22, getRenderableTiles: () => [heights], getSourceTile: () => heights },
    },
    getSource: (id: string) => (id === "mtk" || id === "dem" ? { minzoom: 0, maxzoom: Z } : undefined),
    getTerrain: () => ({ source: "dem", exaggeration: 1 }),
    getCenter: () => new Mirrored().center,
    getZoom: () => 15,
    getGlobalState: () => ({}),
    areTilesLoaded: () => true,
    coveringTiles: () => [tile.tileID],
  };
  return { map: map as unknown as MaplibreMap, tile, heights, ids, fire: map.fire };
}
/** The middle of the tile. */
class Mirrored {
  center = {
    lng: (X + 0.5) * SIZE * 360 - 180,
    lat: (360 / Math.PI) * Math.atan(Math.exp((180 - (Y + 0.5) * SIZE * 360) * (Math.PI / 180))) - 90,
  };
}

const options = { id: "b", source: "mtk", sourceLayer: "road", tileZoom: Z, kinds: ["motorway"] };
const lines = new StyleLines([{ id: "road", type: "line", source: "mtk", paint: { "line-color": "#f00", "line-width": 6 } }]);

/** A worker in the same thread; `post` holds its answers back. */
function port(post = (f: () => void) => f(), pause?: (go: () => void) => void) {
  const sent: ToWorker[] = [];
  const it = {
    onmessage: null as Port["onmessage"],
    onerror: null as Port["onerror"],
    terminate: vi.fn<() => void>(),
    postMessage: (message: ToWorker) => {
      sent.push(message);
      builder.take(structuredClone(message));
    },
  };
  const builder = new Builder((message: FromWorker) => {
    const data = structuredClone(message);
    post(() => it.onmessage?.call(it as never, { data } as MessageEvent));
  }, pause);
  return { port: it, sent };
}

const setup = (post?: (f: () => void) => void, pause?: (go: () => void) => void) => {
  const scene = mapOf();
  const worker = port(post, pause);
  const events = { onGround: vi.fn(), onLabels: vi.fn(), onNames: vi.fn() };
  const remote = new RemoteBuilds(scene.map, () => worker.port, events);
  const add = () => remote.add("b", { message: { kind: "bridges", options: plain(options), takeover: true, labels: false } });
  add();
  const ask = () => {
    const answer = vi.fn<(done?: RemoteDone) => void>();
    const isAsked = remote.request("b", { lines, sources: ["mtk"], courses: true }, answer);
    return { isAsked, answer };
  };
  return { ...scene, ...worker, events, remote, add, ask };
};
const typesOf = (sent: ToWorker[]) => sent.map(({ type }) => type);

describe("the worker's builds", () => {
  it("give a bridge over the valley, with the rows of the style's lines", () => {
    const { ask, events } = setup();
    const { isAsked, answer } = ask();
    expect(isAsked).toBe(true);
    const done = answer.mock.calls[0][0]!;
    const { mesh, ribbons, flat } = done.built!;
    expect(flat).toBe(false);
    expect(mesh.byteLength % (4 * PACKED_BYTES)).toBe(0);
    const floats = new Float32Array(mesh);
    const size = PACKED_BYTES / 4;
    const heights = Array.from({ length: floats.length / size }, (_, i) => floats[i * size + 2] + floats[i * size + 3]);
    // Piers down into the valley, the deck at the height of its ends.
    expect(Math.min(...heights)).toBeLessThan(85);
    expect(Math.max(...heights)).toBeGreaterThan(99);
    expect(ribbons!.length).toBeGreaterThan(0);
    // The lines the map draws with know the rows as well.
    expect(done.lines!.table(15, 47, {}).length).toBeGreaterThan(0);
    expect(done.made).toMatchObject({ courses: [{ track: false }, { track: false }] });
    expect(events.onGround).toHaveBeenCalled();
  });

  it("are at rest once the names and symbols are there as well, and the tiles beyond the view", () => {
    const held: (() => void)[] = [];
    const { ask, remote, port } = setup((f) => void held.push(f));
    expect(remote.isIdle).toBe(true);
    const { answer } = ask();
    while (!answer.mock.calls.length) held.shift()!();
    expect(remote.isIdle).toBe(false);
    for (const f of held.splice(0)) f();
    expect(remote.isIdle).toBe(true);
    const loadFar = vi.fn<NonNullable<RemoteLayer["loadFar"]>>();
    const onFar = vi.fn<() => void>();
    remote.add("t", { message: { kind: "tunnels", options: plain(options), takeover: false, labels: false }, loadFar, onFar });
    const wants = [{ what: "lines" as const, source: "mtk", z: 12, x: 1, y: 2 }];
    const say = (message: object) => port.onmessage!.call(port as never, { data: { run: 0, id: "t", ...message } } as MessageEvent);
    say({ type: "far", wants });
    expect(loadFar).toHaveBeenCalledWith(wants, expect.any(Function));
    expect(remote.isIdle).toBe(false);
    say({ type: "far", wants: [] });
    expect(onFar).toHaveBeenCalledTimes(1);
    expect(remote.isIdle).toBe(true);
  });

  it("are at rest without the build of a layer that went before its turn", () => {
    const steps: (() => void)[] = [];
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (clock += 10));
    const { ask, remote } = setup(undefined, (go) => void steps.push(go));
    ask();
    ask();
    remote.remove("b");
    expect(remote.isIdle).toBe(false);
    while (steps.length) steps.shift()!();
    vi.restoreAllMocks();
    expect(remote.isIdle).toBe(true);
  });

  it("are not at rest while first lines are on their way", () => {
    const held: (() => void)[] = [];
    const { remote, fire } = setup((f) => void held.push(f));
    remote.follow(
      "b",
      "mtk",
      () => ({ lines, sources: ["mtk"], courses: true }),
      () => {},
    );
    fire("render");
    expect(remote.isIdle).toBe(false);
    for (const f of held.splice(0)) f();
    expect(remote.isIdle).toBe(true);
  });

  it("send a tile only once, and of its heights only the border when that changes", () => {
    const { ask, sent, fire, heights } = setup();
    ask();
    expect(typesOf(sent)).toEqual(["clear", "view", "add", "build"]);
    expect(sent[1]).toMatchObject({ tiles: [{}], dems: [{}], borders: [] });
    // Nothing has changed since.
    ask();
    expect(typesOf(sent).slice(4)).toEqual(["build"]);
    heights.dem.data[0] = 7;
    fire("data");
    const { answer } = ask();
    expect(sent[5]).toMatchObject({ type: "view", tiles: [], dems: [], borders: [{}] });
    // Nor does a build have anything new to say.
    expect(answer.mock.calls[0][0]!.built).toBeUndefined();
  });

  it("read heights and lines as the map has them", () => {
    const { map } = mapOf();
    const mirror = new Mirror();
    mirror.take(structuredClone(new ViewReader().read(map, ["mtk"])!));
    const { lng, lat } = new Mirrored().center;
    expect(mirror.map!.queryTerrainElevation({ lng, lat })).toBeCloseTo(80);
    expect(mirror.map!.queryTerrainElevation({ lng: lng + SIZE * 100, lat })).toBeCloseTo(100);
    const found = mirror.map!.querySourceFeatures("mtk", { sourceLayer: "road", filter: ["==", ["get", "crossing"], "bridge"] });
    expect(found).toHaveLength(2);
    const { coordinates } = found[0].geometry as GeoJSON.LineString;
    expect(coordinates[0][0]).toBeCloseTo((X + 1500 / EXTENT) * SIZE * 360 - 180, 9);
  });

  it("are left to the layers where MapLibre keeps its tiles in another way", () => {
    const { ask, map, sent, remote } = setup();
    Object.assign(map, { style: {} });
    expect(ask().isAsked).toBe(false);
    expect(sent).toEqual([]);
    expect(remote.isWorking).toBe(false);
  });

  it("are left to the layers once the worker fails, also the one they wait for", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { ask, port } = setup(() => {});
    const { answer } = ask();
    expect(answer).not.toHaveBeenCalled();
    port.onerror!.call(port as never, { message: "blocked" } as ErrorEvent);
    expect(answer).toHaveBeenCalledExactlyOnceWith();
    expect(port.terminate).toHaveBeenCalled();
    expect(ask().isAsked).toBe(false);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it("no longer count once the scene has changed", () => {
    const late: (() => void)[] = [];
    const { ask, remote, add, events } = setup((f) => void late.push(f));
    const { answer } = ask();
    remote.clear();
    add();
    const next = ask();
    late.forEach((f) => f());
    expect(answer).not.toHaveBeenCalled();
    expect(next.answer).toHaveBeenCalledOnce();
    expect(next.answer.mock.calls[0][0]!.built).toBeDefined();
    expect(events.onGround).toHaveBeenCalledOnce();
  });
});

describe("the first lines", () => {
  const follow = (scene: ReturnType<typeof setup>) => {
    const show = vi.fn<(first?: First, lines?: StyleLines) => void>();
    scene.remote.follow("b", "mtk", () => ({ lines, sources: ["mtk"], courses: true }), show);
    expect(show).not.toHaveBeenCalled();
    scene.fire("render");
    return show;
  };
  /** The heights of the northern bridge. */
  const heightsOf = ({ ribbons }: First) =>
    Array.from({ length: ribbons.length / RIBBON_FLOATS }, (_, i) => ribbons.subarray(i * RIBBON_FLOATS)).flatMap(([, y, base]) => (y > 0 ? [base] : []));

  it("span the valley before anything is built", () => {
    const scene = setup();
    const show = follow(scene);
    expect(typesOf(scene.sent)).toEqual(["clear", "view", "add", "first"]);
    const [first, drawn] = show.mock.calls[0];
    const heights = heightsOf(first!);
    expect(heights.length).toBeGreaterThan(0);
    expect(Math.min(...heights)).toBeGreaterThan(99);
    expect(drawn!.table(15, 47, {}).length).toBeGreaterThan(0);
  });

  it("are asked for again only when the map shows other tiles", () => {
    const scene = setup();
    const show = follow(scene);
    scene.fire("render");
    scene.fire("render");
    expect(show).toHaveBeenCalledTimes(1);
    scene.ids.push("b");
    scene.fire("render");
    expect(show).toHaveBeenCalledTimes(2);
  });

  it("get the heights of terrain that comes later, also on a map at rest", () => {
    vi.useFakeTimers();
    const scene = setup();
    const show = follow(scene);
    scene.fire("sourcedata", { tile: {}, sourceId: "dem" });
    scene.fire("sourcedata", { tile: {}, sourceId: "dem" });
    expect(show).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(show).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("end where a build has the bridge", () => {
    const scene = setup();
    const show = follow(scene);
    const { answer } = scene.ask();
    expect(answer.mock.calls[0][0]!.built).toBeDefined();
    expect(answer.mock.calls[0][0]!.first).toBeUndefined();
    scene.ids.push("b");
    scene.fire("render");
    expect(show).toHaveBeenLastCalledWith(undefined, expect.anything());
  });

  it("come in the middle of a build, which goes on unchanged", () => {
    const whole = setup().ask().answer.mock.calls[0][0]!;
    const steps: (() => void)[] = [];
    const scene = setup(undefined, (go) => void steps.push(go));
    vi.spyOn(performance, "now").mockImplementation(() => (clock += 10));
    let clock = 0;
    const { answer } = scene.ask();
    steps.shift()!();
    expect(answer).not.toHaveBeenCalled();
    const show = follow(scene);
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ origin: whole.built!.origin }), expect.anything());
    while (steps.length) steps.shift()!();
    vi.restoreAllMocks();
    const { built, first } = answer.mock.calls[0][0]!;
    expect(new Uint8Array(built!.mesh)).toEqual(new Uint8Array(whole.built!.mesh));
    expect(first).toBeUndefined();
  });
});

describe("a packed mesh", () => {
  it("has the triangles of the one it is made of", () => {
    const builder = new MeshBuilder(["a", "b"]);
    builder.quad([0, 0, 5, 1], [1.5, 0, 5, 1], [1.5, 2, 5, 1, 0.5, -1.25, 3], [0, 2, 5, 1], [0, 0, 1], "a");
    builder.quad([0, 0, 5, 0], [1, 1, 5, 0], [1, 1, 9, 2], [0, 0, 9, 2], [1, -1, 0], "b");
    const mesh = builder.result();
    const packed = finish(pack(mesh));
    const view = new DataView(packed);
    const found = Array.from({ length: mesh.length / VERTEX_FLOATS }, (_, i) => {
      const at = (Math.floor(i / 6) * 4 + QUAD[i % 6]) * PACKED_BYTES;
      return [
        ...[0, 4, 8, 12].map((o) => view.getFloat32(at + o, true)),
        ...[16, 17, 18].map((o) => view.getInt8(at + o) / 127),
        view.getInt8(at + 19),
        ...[20, 22].map((o) => view.getInt16(at + o, true) / GROW_UNIT),
        view.getInt8(at + 24),
      ];
    }).flat();
    expect(found).toHaveLength(mesh.length);
    found.forEach((v, i) => expect(v).toBeCloseTo(mesh[i], 2));
  });
});
