import { describe, expect, it, vi } from "vitest";
import { MercatorCoordinate, type Map as MaplibreMap } from "maplibre-gl";
import { AppLines, hasAppLines, ON_BRIDGES_METADATA_KEY } from "../src/appLines/AppLines";
import type { DeckCourse } from "../src/appLines/onDecks";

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
} = {}) {
  let list = layers;
  const listeners = new Set<(e: unknown) => void>();
  const makeSource = (data: unknown) => {
    const source = { type: "geojson", data, setData: (d: unknown) => void (source.data = d), getData: () => Promise.resolve(source.data) };
    return source;
  };
  const sources = new Map<string, { type: string; data?: unknown }>([
    ["mtk", { type: "vector" }],
    ["r", makeSource({ type: "FeatureCollection", features: [over({ name: "x" }), beside] })],
  ]);
  const map = {
    getLayersOrder: () => list.map(({ id }) => id),
    getLayer: (id: string) => list.find((l) => l.id === id),
    addLayer: (layer: Layer, before?: string) => void list.splice(before ? list.findIndex((l) => l.id === before) : list.length, 0, layer),
    removeLayer: (id: string) => void (list = list.filter((l) => l.id !== id)),
    getPaintProperty: (id: string, k: string) => list.find((l) => l.id === id)?.paint?.[k],
    setPaintProperty: (id: string, k: string, v: unknown) => {
      const layer = list.find((l) => l.id === id)!;
      layer.paint = { ...layer.paint, [k]: v };
    },
    getSource: (id: string) => sources.get(id),
    getStyle: () => ({ sources: { r: { type: "geojson", data: {}, tolerance: 0.1 } } }),
    addSource: vi.fn((id: string, { data }: { data: unknown }) => void sources.set(id, makeSource(data))),
    removeSource: (id: string) => void sources.delete(id),
    isSourceLoaded: () => true,
    setFeatureState: () => {},
    getCenter: () => ({ lng: 0.002, lat: 0 }),
    getZoom: () => 16,
    getTerrain: () => ({ source: "dem", exaggeration: 1 }),
    triggerRepaint: () => {},
    on: (_: string, f: (e: unknown) => void) => void listeners.add(f),
    off: (_: string, f: (e: unknown) => void) => void listeners.delete(f),
  };
  const lines = new AppLines({
    prefix: "scene3d-",
    decks: () => decks,
    ways: () => [],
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
    const { map, lines, fire, start } = setup();
    await start();
    fire(COPY);
    map.setPaintProperty("route", "line-width", 8);
    lines.sync();
    expect(map.getLayer("route:bridges_3d")!.paint).toMatchObject({ "line-width": 8, "line-opacity": 0.9 });
    map.setPaintProperty("route", "line-opacity", 0.4);
    lines.sync();
    expect(map.getLayer("route:bridges_3d")!.paint).toMatchObject({ "line-width": 8, "line-opacity": 0.4 });
    expect(map.getPaintProperty("route", "line-opacity")).toEqual(["literal", 0]);
    expect(map.getLayersOrder()).toEqual(["road", "route", "route:bridges_3d", "label"]);
  });

  it("cleans up behind layers the app removes, and copies those it adds", async () => {
    const { map, lines, sources, fire, start, settle } = setup();
    await start();
    fire(COPY);
    map.addLayer({ id: "arrows", type: "symbol", source: "r", metadata: marked }, "label");
    lines.sync();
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
