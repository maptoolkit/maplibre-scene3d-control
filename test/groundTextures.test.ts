import { describe, expect, it } from "vitest";
import type { Map as MaplibreMap } from "maplibre-gl";
import { keepTextures } from "../src/groundTextures";

describe("keepTextures", () => {
  const setup = (extra: object[] = []) => {
    const layers = [
      { id: "roads", type: "line", source: "mtk" },
      { id: "names", type: "symbol", source: "labels" },
      { id: "cut", type: "line", source: "cut" },
      { id: "model", type: "custom", implementation: {} },
      ...extra,
    ] as { id: string }[];
    const renewed: unknown[] = [];
    const map = {
      getLayersOrder: () => layers.map(({ id }) => id),
      getLayer: (id: string) => layers.find((l) => l.id === id),
      _handleTerrainDataEvent: (e: { sourceId?: string; dataType: string }) => void renewed.push(e.sourceId ?? e.dataType),
    };
    const own = map._handleTerrainDataEvent;
    let waiting = true;
    const back = keepTextures(map as unknown as MaplibreMap, (source) => source === "cut" && waiting);
    const load = (sourceId: string, type = "vector") =>
      (map._handleTerrainDataEvent as (e: object, t: string) => void)({ dataType: "source", sourceId, tile: {}, source: { type } }, "dem");
    return { map, own, back, load, renewed, done: () => (waiting = false) };
  };

  it("renews the ground only for sources that have something on it", () => {
    const { load, renewed, map } = setup();
    for (const source of ["mtk", "labels", "buildings", "dem"]) load(source);
    load("photo", "image");
    map._handleTerrainDataEvent({ dataType: "style" });
    expect(renewed).toEqual(["mtk", "dem", "photo", "style"]);
  });

  it("leaves it for later where the lines come tile by tile", () => {
    const { load, renewed, done } = setup();
    load("cut");
    expect(renewed).toEqual([]);
    done();
    load("cut");
    expect(renewed).toEqual(["cut"]);
  });

  it("renews it for every source with a custom layer on the ground", () => {
    const { load, renewed } = setup([{ id: "own", type: "custom", implementation: { renderToTerrainTile: () => {} } }]);
    load("labels");
    expect(renewed).toEqual(["labels"]);
  });

  it("can be taken back, and does without the method", () => {
    const { map, own, back } = setup();
    back();
    expect(map._handleTerrainDataEvent).toBe(own);
    expect(() => keepTextures({} as MaplibreMap, () => false)()).not.toThrow();
  });
});
