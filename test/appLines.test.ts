import { describe, expect, it, vi } from "vitest";
import { MercatorCoordinate, type Map as MaplibreMap } from "maplibre-gl";
import { AppLines, hasAppLines, ON_BRIDGES_METADATA_KEY } from "../src/appLines/AppLines";
import type { DeckCourse } from "../src/appLines/onDecks";
import type { StyleLines } from "../src/styleLines";

type Layer = { id: string; type: string; source?: string; paint?: Record<string, unknown>; [k: string]: unknown };
const marked = { [ON_BRIDGES_METADATA_KEY]: true };
const route = (): Layer => ({
  id: "route",
  type: "line",
  source: "r",
  metadata: marked,
  paint: { "line-color": "#d6006c", "line-width": 4, "line-opacity": 0.9 },
});
const COPY = "scene3d-app_lines:r";

/** Along the equator a degree is 111 km: the deck lies from 0.001 to 0.003 degrees, 10 m high. */
const lineTo = (...lngs: number[]) => ({ type: "LineString", coordinates: lngs.map((lng) => [lng, 0]) });
const over = (properties = {}) => ({ type: "Feature", properties, geometry: lineTo(0, 0.004) });
const beside = { type: "Feature", properties: { other: 1 }, geometry: lineTo(0.01, 0.02) };
const at = (lng: number) => MercatorCoordinate.fromLngLat([lng, 0]);
const DECK: DeckCourse = {
  points: [0.001, 0.0015, 0.0025, 0.003].map((lng, i) => ({ x: at(lng).x, y: at(lng).y, base: 0, offset: i % 3 ? 10 : 0, ground: 0 })),
  half: 3,
  track: false,
  open: [false, false],
};

function setup({
  layers = [{ id: "road", type: "line", source: "mtk" }, route(), { id: "label", type: "symbol", source: "mtk" }] as Layer[],
  decks = [DECK],
  options = {} as Record<string, unknown>,
  symbols = false,
} = {}) {
  let list = layers;
  const listeners = new Set<(e: unknown) => void>();
  const makeSource = (data: unknown, own: Record<string, unknown> = {}) => {
    const source = {
      type: "geojson",
      data,
      setData: (d: unknown) => void (source.data = d),
      getData: () => Promise.resolve(source.data),
      serialize: () => ({ ...own, type: "geojson", data: source.data }),
    };
    return source;
  };
  const sources = new Map<string, { type: string; data?: unknown }>([
    ["mtk", { type: "vector" }],
    ["r", makeSource({ type: "FeatureCollection", features: [over({ name: "x" }), beside] }, { tolerance: 0.1, ...options })],
  ]);
  const map = {
    getLayersOrder: () => list.map(({ id }) => id),
    getLayer: (id: string) => list.find((l) => l.id === id),
    addLayer: vi.fn((layer: Layer, before?: string) => void list.splice(before ? list.findIndex((l) => l.id === before) : list.length, 0, layer)),
    removeLayer: (id: string) => void (list = list.filter((l) => l.id !== id)),
    getPaintProperty: (id: string, k: string) => list.find((l) => l.id === id)?.paint?.[k],
    setPaintProperty: (id: string, k: string, v: unknown) => {
      const layer = list.find((l) => l.id === id)!;
      layer.paint = { ...layer.paint, [k]: v };
    },
    getSource: (id: string) => sources.get(id),
    addSource: vi.fn((id: string, { data }: { data: unknown }) => void sources.set(id, makeSource(data))),
    // As MapLibre, which keeps a source that a layer still uses.
    removeSource: (id: string) => {
      const user = list.find(({ source }) => source === id);
      if (user) throw new Error(`Source "${id}" cannot be removed while layer "${user.id}" is using it.`);
      sources.delete(id);
    },
    isSourceLoaded: () => true,
    setFeatureState: () => {},
    getCenter: () => ({ lng: 0.002, lat: 0 }),
    getCenterElevation: () => 0,
    getZoom: () => 16,
    getTerrain: () => ({ source: "dem", exaggeration: 1 }),
    triggerRepaint: () => {},
    on: (type: string, f: (e: unknown) => void) => void (type === "sourcedata" && listeners.add(f)),
    off: (_: string, f: (e: unknown) => void) => void listeners.delete(f),
  };
  const lines = new AppLines({
    prefix: "scene3d-",
    decks: () => decks,
    ways: () => [],
    symbols,
    isLegacyFilter: (f) => (f as unknown[] | undefined)?.[1] === "kind",
  });
  const gl = new Proxy({}, { get: () => () => ({}) }) as WebGL2RenderingContext;
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const fire = (sourceId: string, sourceDataType = "content") => [...listeners].forEach((f) => f({ sourceId, sourceDataType }));
  const start = async () => {
    lines.onAdd(map as unknown as MaplibreMap, gl);
    const set = vi.spyOn((lines as unknown as { renderer: { set: () => void } }).renderer, "set");
    await settle();
    return set;
  };
  return { map, lines, decks, sources, listeners, settle, fire, start };
}
/** The lines the renderer has got last. */
const drawnBy = (set: { mock: { lastCall?: unknown[] } }) => set.mock.lastCall as [Float32Array, StyleLines];
type Collection = { features: { properties: unknown; geometry: { type: string; coordinates: number[][][] } }[] };

describe("AppLines", () => {
  it("leaves the app's layers alone while nothing lies on a bridge", async () => {
    const { map, start } = setup({ decks: [] });
    await start();
    expect(map.addSource).not.toHaveBeenCalled();
    expect(map.getLayersOrder()).toEqual(["road", "route", "label"]);
    expect(map.getPaintProperty("route", "line-opacity")).toBe(0.9);
  });

  it("draws the line on the deck and the rest in a copy, which takes over once it is drawn", async () => {
    const { map, sources, fire, start } = setup();
    const set = await start();
    const { features } = sources.get(COPY)!.data as Collection;
    expect(features[1]).toBe(beside);
    expect(features[0].properties).toEqual({ name: "x" });
    const [before, after] = features[0].geometry.coordinates;
    expect(before[0]).toEqual([0, 0]);
    expect(before[1][0]).toBeCloseTo(0.001, 4);
    expect(after[0][0]).toBeCloseTo(0.003, 4);
    expect(after[1]).toEqual([0.004, 0]);
    expect((set.mock.lastCall as unknown as [{ vertices?: unknown }])[0]).toBeTruthy();

    expect(map.addSource).toHaveBeenCalledWith(COPY, expect.objectContaining({ tolerance: 0.1 }));
    expect(map.getLayersOrder()).toEqual(["road", "route", "route:bridges_3d", "label"]);
    const copy = map.getLayer("route:bridges_3d")!;
    expect(copy).toMatchObject({ source: COPY, paint: route().paint, metadata: {} });
    expect(map.getPaintProperty("route", "line-opacity")).toBe(0.9);
    fire(COPY, "metadata");
    expect(map.getPaintProperty("route", "line-opacity")).toBe(0.9);
    fire(COPY);
    expect(map.getPaintProperty("route", "line-opacity")).toEqual(["literal", 0]);
    expect(map.getPaintProperty("route:bridges_3d", "line-opacity")).toBe(0.9);
  });

  it("follows new data, and goes back to the ground with it", async () => {
    const { sources, settle, fire, start } = setup();
    await start();
    const source = sources.get("r")!;
    source.data = { type: "Feature", properties: {}, geometry: lineTo(0.002, 0.004) };
    fire("r");
    await settle();
    const { features } = sources.get(COPY)!.data as Collection;
    expect(features).toHaveLength(1);
    expect(features[0].geometry.coordinates).toHaveLength(1);
    source.data = lineTo(0.01, 0.02);
    fire("r");
    await settle();
    expect((sources.get(COPY)!.data as Collection).features[0].geometry).toEqual(source.data);
  });

  it("only sets the data of the copy anew when something has changed", async () => {
    const { lines, decks, sources, settle, start } = setup();
    await start();
    const { data } = sources.get(COPY)!;
    lines.renew();
    await settle();
    expect(sources.get(COPY)!.data).toBe(data);
    decks.pop();
    lines.renew();
    await settle();
    expect((sources.get(COPY)!.data as Collection).features[0]).toMatchObject(over());
  });

  it("takes over what the app changes on its layer, its opacity too", async () => {
    const { map, lines, fire, start, settle } = setup();
    await start();
    fire(COPY);
    map.setPaintProperty("route", "line-width", 8);
    lines.sync();
    await settle();
    expect(map.getLayer("route:bridges_3d")!.paint).toMatchObject({ "line-width": 8, "line-opacity": 0.9 });
    map.setPaintProperty("route", "line-opacity", 0.4);
    lines.sync();
    await settle();
    expect(map.getLayer("route:bridges_3d")!.paint).toMatchObject({ "line-width": 8, "line-opacity": 0.4 });
    expect(map.getPaintProperty("route", "line-opacity")).toEqual(["literal", 0]);
    expect(map.getLayersOrder()).toEqual(["road", "route", "route:bridges_3d", "label"]);
  });

  it("sets another paint on the copy instead of adding it again", async () => {
    const { map, lines, fire, start, settle } = setup();
    await start();
    fire(COPY);
    const copy = map.getLayer("route:bridges_3d")!;
    map.addLayer.mockClear();
    for (const width of [5, 6, 7]) {
      map.setPaintProperty("route", "line-width", width);
      lines.sync();
      await settle();
    }
    map.setPaintProperty("route", "line-color", undefined);
    lines.sync();
    await settle();
    expect(map.addLayer).not.toHaveBeenCalled();
    expect(map.getLayer("route:bridges_3d")).toBe(copy);
    expect(copy.paint).toEqual({ "line-width": 7, "line-opacity": 0.9, "line-color": undefined });
    // Another filter is another layer.
    map.getLayer("route")!.filter = ["==", ["get", "name"], "x"];
    lines.sync();
    await settle();
    expect(map.addLayer).toHaveBeenCalledTimes(1);
    expect(map.getLayer("route:bridges_3d")).toMatchObject({ filter: ["==", ["get", "name"], "x"], paint: { "line-width": 7 } });
  });

  it("adds no layer while the map draws, which is when it tells of a change", async () => {
    const { map, lines, fire, start, settle } = setup();
    await start();
    fire(COPY);
    map.addLayer({ ...route(), id: "second" }, "label");
    map.addLayer.mockClear();
    lines.sync();
    expect(map.addLayer).not.toHaveBeenCalled();
    await settle();
    expect(map.getLayersOrder()).toEqual(["road", "route", "route:bridges_3d", "second", "second:bridges_3d", "label"]);
  });

  it("follows a layer to another source", async () => {
    const { map, lines, sources, fire, start, settle } = setup();
    await start();
    fire(COPY);
    map.addSource("r2", { data: over() });
    map.removeLayer("route");
    map.addLayer({ ...route(), source: "r2" }, "route:bridges_3d");
    lines.sync();
    expect(sources.has(COPY)).toBe(false);
    expect(map.getLayersOrder()).toEqual(["road", "route", "label"]);
    expect(map.getPaintProperty("route", "line-opacity")).toBe(0.9);
    await settle();
    expect(map.getLayer("route:bridges_3d")).toMatchObject({ source: "scene3d-app_lines:r2" });
    fire("scene3d-app_lines:r2");
    expect(map.getPaintProperty("route", "line-opacity")).toEqual(["literal", 0]);
  });

  describe("ids of the features", () => {
    const only = (id: unknown): Layer => ({ ...route(), filter: ["==", ["id"], id] });
    /** The colours on the deck, as red, green and blue, one per line drawn. */
    const colours = async (layer: Layer, features: object[], options = {}) => {
      const { sources, start } = setup({ layers: [layer], options });
      sources.get("r")!.data = { type: "FeatureCollection", features };
      const [vertices, lines] = drawnBy(await start());
      expect(vertices.length > 0).toBe(lines.size > 0);
      const table = lines.table(16, 0);
      return Array.from({ length: lines.size }, (_, i) => [...table.slice(i * 16, i * 16 + 3)]);
    };
    const [RED, BLUE] = [
      [1, 0, 0],
      [0, 0, 1],
    ];
    const byId = (id: unknown): Layer => ({ ...route(), paint: { "line-width": 4, "line-color": ["case", ["==", ["id"], id], "#f00", "#00f"] } });

    it("reach the filter of the layer", async () => {
      const features = [{ ...over(), id: 7 }, { ...over(), id: "8" }, over()];
      expect(await colours(only(7), features)).toHaveLength(1);
      expect(await colours(only(8), features)).toHaveLength(1);
      expect(await colours(only(9), features)).toHaveLength(0);
    });

    it("reach its colour, for each feature its own", async () => {
      const features = [{ ...over(), id: 7 }, { ...over(), id: 8 }, over()];
      expect(await colours(byId(7), features)).toEqual([RED, BLUE, BLUE]);
    });

    it("are those the source makes: from a property, or by counting", async () => {
      const features = [over({ name: "a" }), over({ name: "b" })];
      expect(await colours(byId("b"), features, { promoteId: "name" })).toEqual([BLUE, RED]);
      expect(await colours(byId(1), features, { generateId: true })).toEqual([BLUE, RED]);
      expect(await colours(only(1), features, { generateId: true })).toHaveLength(1);
      expect(await colours(only(12), [over({ no: "12" })], { promoteId: "no" })).toHaveLength(1);
    });
  });

  it("draws what goes through a tunnel apart from what is on a deck", async () => {
    const under: DeckCourse = { ...DECK, points: DECK.points.map((p) => ({ ...p, offset: 0, ground: p.offset * 3 })), buried: true };
    const { map, lines, sources, start } = setup({ decks: [under], symbols: true });
    const set = await start();
    const { buriedRenderer } = lines as unknown as { buriedRenderer: { count: number; draw: (how: object) => void } };
    expect(drawnBy(set)[0]).toHaveLength(0);
    expect(buriedRenderer.count).toBeGreaterThan(0);
    expect((sources.get(COPY)!.data as Collection).features[0].geometry.coordinates).toHaveLength(2);
    expect(sources.has("scene3d-app_symbols")).toBe(false);
    const draw = vi.spyOn(buriedRenderer, "draw").mockImplementation(() => {});
    Object.assign(map, { getGlobalState: () => ({}) });
    lines.drawBuried({ defaultProjectionData: { mainMatrix: new Float32Array(16) } } as never);
    expect(draw).toHaveBeenCalledWith(expect.objectContaining({ buried: true }));
  });

  it("leaves out what the source filters", async () => {
    const { map, sources, settle, fire, start } = setup({ options: { filter: ["==", ["get", "name"], "x"] } });
    const set = await start();
    expect(drawnBy(set)[1].size).toBe(1);
    expect((sources.get(COPY)!.data as Collection).features.map(({ properties }) => properties)).toEqual([{ name: "x" }]);
    expect(map.addSource.mock.lastCall![1]).not.toHaveProperty("filter");
    sources.get("r")!.data = { type: "FeatureCollection", features: [over({ name: "y" })] };
    fire("r");
    await settle();
    expect(drawnBy(set)[1].size).toBe(0);
    // MapLibre does not ask it for a feature on its own.
    sources.get("r")!.data = over({ name: "y" });
    fire("r");
    await settle();
    expect(drawnBy(set)[1].size).toBe(1);
  });

  describe("symbols along a line", () => {
    const arrows: Layer = {
      id: "arrows",
      type: "symbol",
      source: "r",
      metadata: marked,
      layout: { "symbol-placement": "line", "symbol-spacing": 100, "icon-image": "arrow" },
    };
    const layers = () => [route(), { ...arrows }, { id: "scene3d-app_lines", type: "custom" }, { id: "label", type: "symbol", source: "mtk" }];
    const RAISED = "arrows:bridges_3d:raised";

    it("go onto the deck, above the lines there", async () => {
      const { map, sources, start } = setup({ layers: layers(), symbols: true });
      await start();
      expect(map.getLayersOrder()).toEqual(["route", "route:bridges_3d", "arrows", "arrows:bridges_3d", "scene3d-app_lines", RAISED, "label"]);
      const layer = map.getLayer(RAISED)!;
      expect(layer).toMatchObject({ source: "scene3d-app_symbols", metadata: {} });
      expect(layer.layout).toEqual({
        "symbol-placement": "line-center",
        "symbol-height-anchor": "absolute",
        "symbol-height-offset": ["get", "scene3d_height"],
        "icon-image": "arrow",
      });
      const { features } = sources.get("scene3d-app_symbols")!.data as unknown as {
        features: { properties: Record<string, unknown>; geometry: { coordinates: number[][] } }[];
      };
      expect(features.length).toBeGreaterThan(1);
      for (const { properties, geometry } of features) {
        expect(properties).toMatchObject({ name: "x", scene3d_layer: "arrows" });
        expect(properties.scene3d_height).toBeGreaterThan(0);
        expect(properties.scene3d_height).toBeLessThanOrEqual(10.1);
        // In the direction of the line.
        const lngs = geometry.coordinates.map(([lng]) => lng);
        expect(lngs).toEqual([...lngs].sort((a, b) => a - b));
      }
    });

    it("lie at the same place on a bridge of coarse tiles, which is looked at in a larger unit", async () => {
      const far: DeckCourse = { ...DECK, points: DECK.points.map((p) => ({ ...p, offset: p.offset * 2 })), zoom: 12 };
      const { sources, start } = setup({ layers: layers(), symbols: true, decks: [far] });
      const [vertices] = drawnBy(await start());
      const xs = [...vertices].filter((_, i) => i % 12 === 0);
      expect(Math.min(...xs)).toBeCloseTo(-111.3, -1);
      expect(Math.max(...xs)).toBeCloseTo(111.3, -1);
      expect(Math.max(...[...vertices].filter((_, i) => i % 12 === 3))).toBeCloseTo(20, 3);
      const { features } = sources.get("scene3d-app_symbols")!.data as unknown as {
        features: { properties: { scene3d_height: number }; geometry: { coordinates: number[][] } }[];
      };
      expect(Math.max(...features.map(({ properties }) => properties.scene3d_height))).toBeCloseTo(20.1, 0);
      const lngs = features.flatMap(({ geometry }) => geometry.coordinates.map(([lng]) => lng));
      expect(Math.min(...lngs)).toBeGreaterThan(0.0009);
      expect(Math.max(...lngs)).toBeLessThan(0.0031);
    });

    it("go with the layer, and with the bridge", async () => {
      const { map, lines, decks, sources, settle, start } = setup({ layers: layers(), symbols: true });
      await start();
      decks.pop();
      lines.renew();
      await settle();
      expect((sources.get("scene3d-app_symbols")!.data as unknown as Collection).features).toHaveLength(0);
      map.removeLayer("arrows");
      lines.sync();
      await settle();
      expect(map.getLayersOrder()).toEqual(["route", "route:bridges_3d", "scene3d-app_lines", "label"]);
      expect(sources.has("scene3d-app_symbols")).toBe(false);
    });

    it("stay off the deck where the map has no height for them", async () => {
      const { map, sources, start } = setup({ layers: layers() });
      await start();
      expect(map.getLayer(RAISED)).toBeUndefined();
      expect(sources.has("scene3d-app_symbols")).toBe(false);
    });

    it("are taken back", async () => {
      const { map, lines, sources, start } = setup({ layers: layers(), symbols: true });
      await start();
      lines.restoreAll();
      expect(map.getLayersOrder()).toEqual(["route", "arrows", "scene3d-app_lines", "label"]);
      expect([...sources.keys()]).toEqual(["mtk", "r"]);
    });
  });

  it("cleans up behind layers the app removes, and copies those it adds", async () => {
    const { map, lines, sources, fire, start, settle } = setup();
    await start();
    fire(COPY);
    map.addLayer({ id: "arrows", type: "symbol", source: "r", metadata: marked }, "label");
    lines.sync();
    await settle();
    expect(map.getLayersOrder()).toEqual(["road", "route", "route:bridges_3d", "arrows", "arrows:bridges_3d", "label"]);
    expect(map.getPaintProperty("arrows", "icon-opacity")).toEqual(["literal", 0]);
    map.removeLayer("route");
    map.removeLayer("arrows");
    lines.sync();
    await settle();
    expect(map.getLayersOrder()).toEqual(["road", "label"]);
    expect(sources.has(COPY)).toBe(false);
  });

  it("starts anew where a style has dropped the copies", async () => {
    const { map, lines, sources, fire, start, settle } = setup();
    await start();
    fire(COPY);
    for (const id of ["route", "route:bridges_3d"]) map.removeLayer(id);
    sources.delete(COPY);
    map.addLayer(route(), "label");
    lines.sync();
    await settle();
    expect(sources.has(COPY)).toBe(true);
    expect(map.getLayersOrder()).toEqual(["road", "route", "route:bridges_3d", "label"]);
    expect(map.getPaintProperty("route", "line-opacity")).toBe(0.9);
    fire(COPY);
    expect(map.getPaintProperty("route", "line-opacity")).toEqual(["literal", 0]);
  });

  it("takes everything back", async () => {
    const { map, lines, sources, listeners, fire, start } = setup();
    await start();
    fire(COPY);
    lines.restoreAll();
    lines.onRemove(map as unknown as MaplibreMap);
    expect(map.getLayersOrder()).toEqual(["road", "route", "label"]);
    expect(map.getPaintProperty("route", "line-opacity")).toBe(0.9);
    expect(sources.has(COPY)).toBe(false);
    expect(listeners.size).toBe(0);
  });

  it("leaves layers on the ground that it cannot draw on a deck or that are not marked", async () => {
    const layers: Layer[] = [
      { ...route(), id: "pattern", paint: { "line-pattern": "dots" } },
      { ...route(), id: "legacy", filter: ["==", "kind", "x"] },
      { ...route(), id: "tiles", source: "mtk" },
      { ...route(), id: "plain", metadata: undefined },
    ];
    const { map, start } = setup({ layers });
    expect(hasAppLines(map as unknown as MaplibreMap)).toBe(true);
    await start();
    expect(map.getLayersOrder()).toEqual(["pattern", "legacy", "tiles", "plain"]);
    expect(map.addSource).not.toHaveBeenCalled();
  });
});
