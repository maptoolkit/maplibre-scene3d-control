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
