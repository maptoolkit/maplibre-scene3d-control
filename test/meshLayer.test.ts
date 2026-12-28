import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Map as MaplibreMap } from "maplibre-gl";
import { BridgeLayer } from "../src/bridges/BridgeLayer";

describe("MeshLayer", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] }));
  afterEach(() => void vi.useRealTimers());

  it("waits long after a slow rebuild while tiles load, but not once the map is at rest", () => {
    const listeners = new Map<string, (e?: unknown) => void>();
    let loaded = false;
    const map = {
      on: (type: string, f: (e?: unknown) => void) => void listeners.set(type, f),
      off: () => {},
      areTilesLoaded: () => loaded,
      isMoving: () => false,
      getTerrain: () => ({ source: "dem" }),
      getSource: () => undefined,
    } as unknown as MaplibreMap;
    const gl = new Proxy({}, { get: () => () => ({}) }) as WebGL2RenderingContext;
    const layer = new BridgeLayer({ id: "b", source: "mtk", sourceLayer: "road", tileZoom: 15, kinds: ["motorway"] });
    // eslint-disable-next-line require-yield
    const rebuild = vi.fn(function* () {
      vi.advanceTimersByTime(1000); // it takes a second
    });
    Object.assign(layer, { rebuild });
    layer.onAdd(map, gl);
    vi.advanceTimersByTime(300);
    expect(rebuild).toHaveBeenCalledTimes(1);
    const tile = () => listeners.get("sourcedata")!({ sourceId: "mtk" });
    tile();
    vi.advanceTimersByTime(3000);
    expect(rebuild).toHaveBeenCalledTimes(1);
    loaded = true;
    listeners.get("idle")!();
    vi.advanceTimersByTime(300);
    expect(rebuild).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(10_000);
    expect(rebuild).toHaveBeenCalledTimes(2);
  });
});

describe("the stairs of a footbridge", () => {
  /** Lengths in metres stand for degrees. */
  const feature = (id: number, properties: object, ...coordinates: [number, number][]) => ({ id, properties, geometry: { type: "LineString", coordinates } });
  const deck = feature(1, { type: "path", subtype: "footway", crossing: "bridge", layer: 1 }, [0, 0], [30, 0], [60, 0]);
  const stairs = (...points: [number, number][]) => feature(2, { type: "steps", subtype: "steps" }, ...points);
  const found = (flight: ReturnType<typeof stairs>) => {
    const map = {
      getZoom: () => 17,
      getSource: () => ({}),
      querySourceFeatures: (_: string, { filter }: { filter: unknown }) => {
        const text = JSON.stringify(filter);
        return text.includes("indoor") ? [flight] : text.includes("bridge") && !text.includes("Polygon") && !text.includes("platform") ? [deck] : [];
      },
    };
    const layer = new BridgeLayer({ id: "b", source: "mtk", sourceLayer: "road", tileZoom: 15, kinds: ["path", "steps"] });
    const same = <T>(p: T) => p;
    const pieces = (layer as unknown as { pieces: (scope: object) => { kind: string }[] }).pieces({ map, toLocal: same, fromMercator: same, toMercator: same });
    return pieces.filter(({ kind }) => kind === "steps").length;
  };

  it("lead up to its ends, and to its middle where they share a point with it", () => {
    expect(found(stairs([60, 0], [70, 5]))).toBe(1);
    expect(found(stairs([30, 0], [35, -20]))).toBe(1);
    // Below it.
    expect(found(stairs([30, 1], [35, -20]))).toBe(0);
    expect(found(stairs([15, 0], [35, -20]))).toBe(0);
  });
});
