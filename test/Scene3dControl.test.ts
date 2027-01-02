import { describe, expect, it, vi } from "vitest";
import type { FilterSpecification, Map as MaplibreMap } from "maplibre-gl";
import { ON_BRIDGES_METADATA_KEY } from "../src/appLines/AppLines";
import { Scene3dControl, SCENE3D_METADATA_KEY, type Scene3dLibrary, type Scene3dManifest } from "../src/Scene3dControl";

const SCENE: Scene3dManifest = {
  version: 1,
  source: "https://example.com/buildings.json",
  building_extruded: { filter: ["!=", ["get", "extrude"], false], paint: { "fill-extrusion-height": ["get", "height"] } },
  building_3d: { paint: { "fill-3d-color": "#eee" }, style_layers: [{ layers: ["building_extruded"], layout: { visibility: "none" } }] },
  models: { tree: "https://example.com/tree.gltf", rock: "models/rock.gltf" },
  gltf: [
    { id: "trees", models: ["tree"], source: "mtk", "source-layer": "natural", minzoom: 15 },
    { id: "rocks", source: "mtk", "source-layer": "natural", position: "top" },
    { id: "elsewhere", source: "other", "source-layer": "x" },
  ],
};

type Layer = { id: string; type: string; layout?: Record<string, unknown>; [k: string]: unknown };

/** The test style's own layers, fresh each time (a style update brings new objects). */
const baseLayers = (): Layer[] => [
  { id: "background", type: "background" },
  { id: "building_extruded", type: "fill-extrusion", layout: {} },
  { id: "road", type: "line" },
  { id: "road_label", type: "symbol" },
  { id: "place_label", type: "symbol" },
];

/** A stand-in for maplibre-gl's Map with just what the control touches. */
function createMap({ metadata = { [SCENE3D_METADATA_KEY]: SCENE } as Record<string, unknown>, zoom = 16, pitch = 60 } = {}) {
  const listeners = new Map<string, Set<(e?: unknown) => void>>();
  // Like MapLibre's Style: the stylesheet it keeps holds the current metadata.
  const makeStyle = () => ({
    _loaded: true,
    stylesheet: {
      get metadata() {
        return metadata;
      },
    },
  });
  let style = makeStyle();
  let layers: Layer[] = baseLayers();
  const sources = new Set(["mtk"]);
  const globalState: Record<string, unknown> = {};
  let terrain: { source: string; exaggeration?: number } | null = null;
  const map = {
    get style() {
      return style;
    },
    on: (t: string, f: (e?: unknown) => void) => void (listeners.get(t) ?? listeners.set(t, new Set()).get(t)!).add(f),
    off: (t: string, f: (e?: unknown) => void) => void listeners.get(t)?.delete(f),
    fire: (t: string) => listeners.get(t)?.forEach((f) => f()),
    // MapLibre serializes no custom layers; the stand-in gives them as id and type only.
    getStyle: () => ({ version: 8, sources: {}, layers: layers.map((l) => (l.type === "custom" ? { id: l.id, type: l.type } : structuredClone(l))), metadata }),
    getLayer: (id: string) => layers.find((l) => l.id === id),
    getLayersOrder: () => layers.map((l) => l.id),
    addLayer: (layer: Layer, before?: string) => {
      const at = before ? layers.findIndex((l) => l.id === before) : -1;
      layers.splice(at < 0 ? layers.length : at, 0, layer);
      listeners.get("styledata")?.forEach((f) => f());
    },
    removeLayer: (id: string) => void (layers = layers.filter((l) => l.id !== id)),
    getSource: (id: string) => (sources.has(id) ? {} : undefined),
    addSource: vi.fn((id: string) => void sources.add(id)),
    removeSource: (id: string) => void sources.delete(id),
    getLayoutProperty: (id: string, k: string) => layers.find((l) => l.id === id)?.layout?.[k],
    getPaintProperty: (id: string, k: string) => (layers.find((l) => l.id === id)?.paint as Record<string, unknown> | undefined)?.[k],
    setPaintProperty: (id: string, k: string, v: unknown) => {
      const l = layers.find((x) => x.id === id);
      if (l) l.paint = { ...(l.paint as Record<string, unknown> | undefined), [k]: v };
    },
    setLayoutProperty: (id: string, k: string, v: unknown) => {
      const l = layers.find((x) => x.id === id);
      if (l) l.layout = { ...l.layout, [k]: v };
    },
    getFilter: (id: string) => layers.find((l) => l.id === id)?.filter,
    setFilter: (id: string, filter: unknown) => {
      const l = layers.find((x) => x.id === id);
      if (l) l.filter = filter ?? undefined;
    },
    getPitch: () => pitch,
    hasImage: () => false,
    addImage: () => {},
    setPitch: (p: number) => {
      pitch = p;
      listeners.get("pitch")?.forEach((f) => f());
    },
    getZoom: () => zoom,
    setZoom: (z: number) => {
      zoom = z;
      listeners.get("zoomend")?.forEach((f) => f());
    },
    getTerrain: () => terrain,
    // Like MapLibre: fires `terrain` on every call, also with the same options.
    setTerrain: (t: { source: string; exaggeration?: number } | null) => {
      terrain = t;
      listeners.get("terrain")?.forEach((f) => f());
    },
    setGlobalStateProperty: (k: string, v: unknown) => void (globalState[k] = v),
    getContainer: () => document.createElement("div"),
    // test helpers
    globalState,
    /** The source's TileJSON arrived, as MapLibre reports it. */
    loadSource: (id: string) => listeners.get("sourcedata")?.forEach((f) => f({ sourceId: id, sourceDataType: "metadata" })),
    ids: () => layers.map((l) => l.id),
    newStyle: (next: Layer[], nextMetadata: Record<string, unknown> = {}) => {
      style = makeStyle();
      layers = next;
      metadata = nextMetadata;
      sources.clear();
      sources.add("mtk");
      listeners.get("style.load")?.forEach((f) => f());
    },
    /**
     * setStyle with diff, as MapLibre does it: layers and sources the new style lacks are dropped, but
     * custom layers stay where they were (MapLibre never serializes them, so the diff never sees them).
     */
    // MapLibre 6 then fires style.load with the same Style object, then styledata; `styleLoad: false`
    // leaves out the style.load, as older MapLibre versions do.
    diffStyle: (next: Layer[], nextMetadata: Record<string, unknown> = {}, { styleLoad = true } = {}) => {
      const old = layers;
      const result = [...next];
      old.forEach((layer, i) => {
        if (layer.type !== "custom") return;
        const prev = old
          .slice(0, i)
          .reverse()
          .find((p) => result.some((r) => r.id === p.id));
        result.splice(prev ? result.findIndex((r) => r.id === prev.id) + 1 : 0, 0, layer);
      });
      layers = result;
      metadata = nextMetadata;
      for (const id of [...sources]) if (id !== "mtk") sources.delete(id);
      if (styleLoad) listeners.get("style.load")?.forEach((f) => f());
      listeners.get("styledata")?.forEach((f) => f());
    },
  };
  return map as typeof map & MaplibreMap;
}

function fakeLibrary() {
  const made: Array<{ kind: string; options: Record<string, unknown>; onRemove: ReturnType<typeof vi.fn> }> = [];
  const factory = (kind: string) =>
    class {
      id: string;
      type = "custom" as const;
      options: Record<string, unknown>;
      onRemove = vi.fn();
      constructor(options: Record<string, unknown>) {
        this.id = options.id as string;
        this.options = options;
        made.push({ kind, options, onRemove: this.onRemove });
      }
      render() {}
    };
  const lib = { Fill3DLayer: factory("fill3d"), GltfLayer: factory("gltf") } as unknown as Scene3dLibrary;
  return { lib, made, load: vi.fn(() => Promise.resolve(lib)) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("Scene3dControl", () => {
  it("builds the style's scene under the labels, with the api key on the source", async () => {
    const map = createMap();
    const { load, made } = fakeLibrary();
    const control = new Scene3dControl({ apiKey: "KEY", library: load });
    control.onAdd(map);
    await flush();

    expect(map.addSource).toHaveBeenCalledWith("scene3d-buildings", { type: "vector", url: "https://example.com/buildings.json?api_key=KEY" });
    expect(map.ids()).toEqual([
      "background",
      "building_extruded",
      "road",
      "scene3d-building_extruded",
      "scene3d-building_3d",
      "scene3d-trees",
      "scene3d-landmark_roads",
      "road_label",
      "place_label",
      "scene3d-rocks",
    ]);
    expect(made.map((m) => m.options.id)).toEqual(["scene3d-building_3d", "scene3d-trees", "scene3d-rocks"]);
    expect(made[1].options.models).toEqual({ tree: "https://example.com/tree.gltf" });
    expect(String((made[2].options.models as Record<string, string>).rock)).toMatch(/\/models\/rock\.gltf$/);
    expect(control.getScene()).toBe(SCENE);
  });

  it("puts a layer right below the style layer its position names, under the labels when the style lacks it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const scene: Scene3dManifest = {
      ...SCENE,
      building_extruded: { ...SCENE.building_extruded, position: "place_label" },
      building_3d: { ...SCENE.building_3d, position: "place_label" },
      gltf: [{ id: "trees", models: ["tree"], source: "mtk", "source-layer": "natural", position: "no_such_layer" }],
    };
    const map = createMap({ metadata: { [SCENE3D_METADATA_KEY]: scene } });
    const { load } = fakeLibrary();
    new Scene3dControl({ library: load }).onAdd(map);
    await flush();
    expect(map.ids()).toEqual([
      "background",
      "building_extruded",
      "road",
      "scene3d-trees",
      "road_label",
      "scene3d-building_extruded",
      "scene3d-building_3d",
      "scene3d-landmark_roads",
      "place_label",
    ]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"no_such_layer"'));

    // A diffed setStyle with the same scene puts LOD1 back where it was: under the Fill3D layer of the same position.
    map.loadSource("scene3d-buildings");
    const before = map.ids();
    map.diffStyle(baseLayers(), { [SCENE3D_METADATA_KEY]: structuredClone(scene) });
    await flush();
    expect(map.ids()).toEqual(before);
    warn.mockRestore();
  });

  it("leaves out vegetation whose source the style lacks, and hides the style's own 3D buildings once its source loads", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const map = createMap();
    const control = new Scene3dControl({ library: fakeLibrary().load });
    control.onAdd(map);
    await flush();
    expect(map.ids()).not.toContain("scene3d-elsewhere");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no source "other"'));
    expect(map.getLayoutProperty("building_extruded", "visibility")).toBeUndefined(); // TileJSON not there yet
    map.loadSource("mtk");
    expect(map.getLayoutProperty("building_extruded", "visibility")).toBeUndefined(); // another source
    map.loadSource("scene3d-buildings");
    expect(map.getLayoutProperty("building_extruded", "visibility")).toBe("none");
    control.onRemove();
    expect(map.getLayoutProperty("building_extruded", "visibility")).toBeUndefined(); // the style's own value again
    expect(map.ids().some((id) => id.startsWith("scene3d-"))).toBe(false);
    warn.mockRestore();
  });

  it("keeps the style's own 3D buildings while the buildings source does not load (missing or wrong API key)", async () => {
    const map = createMap();
    const control = new Scene3dControl({ library: fakeLibrary().load });
    control.onAdd(map);
    await flush();
    // MapLibre answers a 403 on the TileJSON with an error event, never with the metadata event.
    expect(map.getLayoutProperty("building_extruded", "visibility")).toBeUndefined();
    control.onRemove();
    map.loadSource("scene3d-buildings"); // a late answer after removal changes nothing
    expect(map.getLayoutProperty("building_extruded", "visibility")).toBeUndefined();
  });

  it("adds no buildings source and hides nothing for a scene without buildings", async () => {
    const map = createMap({ metadata: { [SCENE3D_METADATA_KEY]: { ...SCENE, building_extruded: undefined, building_3d: undefined } } });
    const control = new Scene3dControl({ library: fakeLibrary().load });
    control.onAdd(map);
    await flush();
    expect(map.addSource).not.toHaveBeenCalled();
    expect(map.ids()).toContain("scene3d-trees");
    map.loadSource("scene3d-buildings");
    expect(map.getLayoutProperty("building_extruded", "visibility")).toBeUndefined();
    // a diffed setStyle with the same trees-only scene keeps it as it is
    const count = map.ids().length;
    map.diffStyle(baseLayers(), { [SCENE3D_METADATA_KEY]: { ...SCENE, building_extruded: undefined, building_3d: undefined } });
    await flush();
    expect(map.addSource).not.toHaveBeenCalled();
    expect(map.ids()).toHaveLength(count);
  });

  it("keeps the 3D layers through a terrain change: they move onto the terrain themselves", async () => {
    const map = createMap();
    const { load, made } = fakeLibrary();
    const control = new Scene3dControl({ library: load });
    control.onAdd(map);
    await flush();
    const count = made.length;
    const layers = control.getLayers();
    map.setTerrain({ source: "dem", exaggeration: 1 }); // terrain on
    map.setTerrain({ source: "dem", exaggeration: 1.5 }); // exaggeration changed
    map.setTerrain(null); // terrain off
    expect(made.length).toBe(count);
    expect(control.getLayers().every((layer, i) => layer === layers[i])).toBe(true);
  });

  it("keeps the tilt in the global state pitch", () => {
    const map = createMap({ pitch: 59.6 });
    new Scene3dControl({ library: fakeLibrary().load }).onAdd(map);
    expect(map.globalState.pitch).toBe(60);
    map.setPitch(31.2);
    expect(map.globalState.pitch).toBe(31);
  });

  it("loads the 3D library only from minzoom", async () => {
    const map = createMap({ zoom: 10 });
    const { load } = fakeLibrary();
    new Scene3dControl({ library: load }).onAdd(map);
    await flush();
    expect(load).not.toHaveBeenCalled();
    expect(map.ids()).toContain("scene3d-building_extruded"); // the native part needs no library
  });

  it("rebuilds from the new style on a style switch, and disposes layers the old style took with it", async () => {
    const map = createMap();
    const { load, made } = fakeLibrary();
    new Scene3dControl({ linesOverTerrain: false, library: load }).onAdd(map);
    await flush();
    const before = made.length;
    map.newStyle(
      [
        { id: "bg", type: "background" },
        { id: "label", type: "symbol" },
      ],
      {},
    );
    await flush();
    expect(made.slice(0, before).every((m) => m.onRemove.mock.calls.length === 1)).toBe(true);
    expect(map.ids()).toEqual(["bg", "label"]); // the new style has no scene

    map.newStyle(
      [
        { id: "bg", type: "background" },
        { id: "label", type: "symbol" },
      ],
      { [SCENE3D_METADATA_KEY]: SCENE },
    );
    await flush();
    expect(map.ids()).toContain("scene3d-trees");
  });

  it.each([
    ["MapLibre 6 (style.load)", true],
    ["older MapLibre (styledata only)", false],
  ])("keeps the 3D layers through a diffed setStyle with the same scene: %s", async (_, styleLoad) => {
    const map = createMap();
    const { load, made } = fakeLibrary();
    new Scene3dControl({ library: load }).onAdd(map);
    await flush();
    map.loadSource("scene3d-buildings");
    const before = map.ids();
    const count = made.length;
    // An editor applying an edit: the same style layers (its own 3D buildings visible again), the same scene.
    map.diffStyle(baseLayers(), { [SCENE3D_METADATA_KEY]: structuredClone(SCENE) }, { styleLoad });
    await flush();
    expect(made).toHaveLength(count); // no new 3D layers
    expect(map.ids()).toEqual(before); // LOD1 back under them
    expect(map.addSource).toHaveBeenCalledTimes(2);
    expect(map.getLayoutProperty("building_extruded", "visibility")).toBe("none"); // the source had loaded: hidden at once
  });

  it("rebuilds after a diffed setStyle with another scene", async () => {
    const map = createMap();
    const { load, made } = fakeLibrary();
    new Scene3dControl({ library: load }).onAdd(map);
    await flush();
    const count = made.length;
    map.diffStyle(baseLayers(), { [SCENE3D_METADATA_KEY]: { ...SCENE, gltf: SCENE.gltf!.slice(0, 1) } });
    await flush();
    expect(made.length).toBe(count + 2); // Fill3D and the one glTF layer, new
    expect(map.ids()).toContain("scene3d-trees");
    expect(map.ids()).not.toContain("scene3d-rocks");
  });

  it("keeps the layers when setScene gets the same scene again", async () => {
    const map = createMap({ metadata: {} });
    const { load, made } = fakeLibrary();
    const control = new Scene3dControl({ library: load });
    control.onAdd(map);
    await control.setScene(SCENE);
    await flush();
    const count = made.length;
    await control.setScene(structuredClone(SCENE));
    await flush();
    expect(made).toHaveLength(count);
    await control.setScene({ ...SCENE, gltf: [] });
    await flush();
    expect(made.length).toBeGreaterThan(count);
  });

  it("builds a scene a diffed setStyle brings and removes one it takes away", async () => {
    const map = createMap({ metadata: {} });
    new Scene3dControl({ linesOverTerrain: false, library: fakeLibrary().load }).onAdd(map);
    await flush();
    expect(map.ids().some((id) => id.startsWith("scene3d-"))).toBe(false);
    map.diffStyle(baseLayers(), { [SCENE3D_METADATA_KEY]: SCENE });
    await flush();
    expect(map.ids()).toEqual(expect.arrayContaining(["scene3d-building_extruded", "scene3d-building_3d", "scene3d-trees"]));
    map.diffStyle(baseLayers(), {});
    await flush();
    expect(map.ids().some((id) => id.startsWith("scene3d-"))).toBe(false);
  });

  it("can be switched off, overridden with another scene and given a toggle button", async () => {
    const map = createMap();
    const control = new Scene3dControl({ library: fakeLibrary().load, button: true });
    const container = control.onAdd(map);
    await flush();
    const button = container.querySelector("button")!;
    expect(button.getAttribute("aria-pressed")).toBe("true");
    button.click();
    expect(control.isEnabled()).toBe(false);
    expect(map.ids().some((id) => id.startsWith("scene3d-"))).toBe(false);

    control.setEnabled(true);
    await control.setScene({ version: 1, source: "https://example.com/b.json", building_extruded: { paint: {} } });
    expect(map.ids().filter((id) => id.startsWith("scene3d-"))).toEqual(["scene3d-building_extruded"]);
    await control.setScene(null);
    expect(map.ids().some((id) => id.startsWith("scene3d-"))).toBe(false);
  });

  it("uses an invisible consumer layer when the scene has Fill3D but no LOD1", async () => {
    const map = createMap({ metadata: { [SCENE3D_METADATA_KEY]: { version: 1, source: "https://example.com/b.json", building_3d: { paint: {} } } } });
    new Scene3dControl({ library: fakeLibrary().load }).onAdd(map);
    await flush();
    const consumer = map.getLayer("scene3d-consumer");
    expect(consumer?.filter).toEqual(["boolean", false]);
  });

  it("passes building_3d.extrusion on to the Fill3DLayer and keeps the building_extruded zoom range", async () => {
    const extrusion = { "source-layer": "buildings2d", filter: ["all", ["!=", ["get", "extrude"], false], [">=", ["zoom"], 15]] as never };
    const scene: Scene3dManifest = {
      ...SCENE,
      building_extruded: { ...SCENE.building_extruded, maxzoom: 15 },
      building_3d: { ...SCENE.building_3d, extrusion },
    };
    const map = createMap({ metadata: { [SCENE3D_METADATA_KEY]: scene } });
    const { load, made } = fakeLibrary();
    new Scene3dControl({ library: load }).onAdd(map);
    await flush();

    expect(made[0].options).toEqual({
      id: "scene3d-building_3d",
      source: "scene3d-buildings",
      "source-layer": "buildings3d",
      paint: SCENE.building_3d!.paint,
      extrusion,
    });
    expect(map.getLayer("scene3d-building_extruded")?.maxzoom).toBe(15);
  });

  it("reads the decks of the landmarks once the tiles are known to have them, so that MapLibre keeps them", async () => {
    const map = createMap();
    const { load } = fakeLibrary();
    new Scene3dControl({ library: load }).onAdd(map);
    await flush();
    let layers = ["road"];
    const { getSource } = map;
    map.getSource = ((id: string) => (id === "mtk" ? { vectorLayerIds: layers } : getSource(id))) as never;
    map.loadSource("mtk");
    expect(map.ids()).not.toContain("scene3d-landmark_deck"); // an error in MapLibre for tiles without that layer
    layers = ["road", "landmark_deck"];
    map.loadSource("mtk");
    map.loadSource("mtk");
    expect(map.ids().filter((id) => id === "scene3d-landmark_deck")).toHaveLength(1);
    expect(map.getLayer("scene3d-landmark_deck")).toMatchObject({ type: "line", source: "mtk", "source-layer": "landmark_deck", filter: ["boolean", false] });
    map.newStyle(baseLayers());
    expect(map.ids()).not.toContain("scene3d-landmark_roads");
  });

  it("takes the decks from a second source of the same tiles when the map has cut its tiles before", async () => {
    const map = createMap();
    const { getSource, getStyle } = map;
    map.getSource = ((id: string) => (id === "mtk" ? { vectorLayerIds: ["road", "landmark_deck"] } : getSource(id))) as never;
    const mtk = { type: "vector", url: "https://example.com/mtk.json" };
    map.getStyle = (() => ({ ...getStyle(), sources: { mtk } })) as never;
    const control = new Scene3dControl({ library: fakeLibrary().load });
    control.onAdd(map);
    await flush();
    expect(map.addSource).toHaveBeenCalledWith("scene3d-landmark_deck", mtk);
    expect(map.getLayer("scene3d-landmark_deck")).toMatchObject({ source: "scene3d-landmark_deck" });
    control.onRemove();
    expect(map.getSource("scene3d-landmark_deck")).toBeUndefined();
  });

  it("leaves the roads to the bridges where the scene draws no landmarks", async () => {
    const map = createMap({ metadata: { [SCENE3D_METADATA_KEY]: { version: 1, source: SCENE.source, bridges_3d: {} } } });
    new Scene3dControl({ library: fakeLibrary().load }).onAdd(map);
    await flush();
    map.setTerrain({ source: "dem" });
    expect(map.ids()).toContain("scene3d-bridges_3d");
    expect(map.ids()).not.toContain("scene3d-landmark_roads");
  });

  it("draws the landmarks as a layer of their own and keeps them out of the buildings", async () => {
    const isLandmark = ["==", ["get", "source"], "landmark"];
    const paint = {
      "fill-3d-color": ["to-color", ["get", "colour"], "#ffffff"],
      "fill-3d-ambient-occlusion-intensity": 0.25,
      "fill-3d-ambient-occlusion-radius": 1.5,
      "fill-3d-ambient-occlusion-ground-radius": 2.5,
    };
    const buildingsPaint = { "fill-3d-color": "#eee", "fill-3d-ambient-occlusion-intensity": 0.5 };
    const scene: Scene3dManifest = { ...SCENE, building_3d: { paint: buildingsPaint }, landmarks_3d: { position: "place_label", paint } };
    const map = createMap({ metadata: { [SCENE3D_METADATA_KEY]: scene } });
    const { load, made } = fakeLibrary();
    const control = new Scene3dControl({ library: load });
    control.onAdd(map);
    await flush();

    // right below the layer its position names, the buildings under the labels as before
    expect(map.ids()).toEqual([
      "background",
      "building_extruded",
      "road",
      "scene3d-building_extruded",
      "scene3d-building_3d",
      "scene3d-trees",
      "road_label",
      "scene3d-landmarks_3d",
      "scene3d-landmark_roads",
      "place_label",
      "scene3d-rocks",
    ]);
    const [fill3d, landmarks] = made;
    expect(landmarks.kind).toBe("fill3d"); // a Fill3DLayer too
    expect(landmarks.options).toEqual({ id: "scene3d-landmarks_3d", source: "scene3d-buildings", "source-layer": "buildings3d", filter: isLandmark, paint });
    expect(fill3d.options.filter).toEqual(["all", ["!", isLandmark]]);
    expect(fill3d.options.paint).toEqual(buildingsPaint); // the AO keys pass through
    expect(scene.building_3d).toEqual({ paint: buildingsPaint }); // the scene itself is left as it is
    expect(control.getLayers().map((l) => l.id)).toContain("scene3d-landmarks_3d");

    // kept through a terrain change like the other 3D layers, removed with them
    map.setTerrain({ source: "dem" });
    expect(made.filter((m) => m.options.id === "scene3d-landmarks_3d")).toHaveLength(1);
    control.onRemove();
    expect(map.ids().some((id) => id.startsWith("scene3d-"))).toBe(false);
  });

  it("combines the buildings' own filter with the landmarks' filter, also one the scene names", async () => {
    const own = ["==", ["get", "kind"], "landmark"];
    const scene: Scene3dManifest = { ...SCENE, building_3d: { filter: ["==", ["get", "type"], "roof"] }, landmarks_3d: { filter: own as never } };
    const map = createMap({ metadata: { [SCENE3D_METADATA_KEY]: scene } });
    const { load, made } = fakeLibrary();
    new Scene3dControl({ library: load }).onAdd(map);
    await flush();
    expect(made[0].options.filter).toEqual(["all", ["==", ["get", "type"], "roof"], ["!", own]]);
    expect(made[1].options.filter).toEqual(own);
    // both under the labels: the landmarks over the buildings
    expect(map.ids().indexOf("scene3d-landmarks_3d")).toBe(map.ids().indexOf("scene3d-building_3d") + 1);
  });

  it("leaves the buildings' layer as it is for a scene without landmarks", async () => {
    const map = createMap();
    const { load, made } = fakeLibrary();
    new Scene3dControl({ library: load }).onAdd(map);
    await flush();
    expect(made[0].options).toEqual({
      id: "scene3d-building_3d",
      source: "scene3d-buildings",
      "source-layer": "buildings3d",
      paint: { "fill-3d-color": "#eee" },
    });
    expect(map.ids()).not.toContain("scene3d-landmarks_3d");
  });

  it("draws landmarks without buildings: the source with a consumer layer, the style's own 3D buildings kept", async () => {
    const scene = { version: 1, source: "https://example.com/b.json", landmarks_3d: { paint: {} } } as Scene3dManifest;
    const map = createMap({ metadata: { [SCENE3D_METADATA_KEY]: scene } });
    const { load, made } = fakeLibrary();
    new Scene3dControl({ apiKey: "KEY", library: load }).onAdd(map);
    await flush();
    expect(map.addSource).toHaveBeenCalledWith("scene3d-buildings", { type: "vector", url: "https://example.com/b.json?api_key=KEY" });
    expect(map.getLayer("scene3d-consumer")?.filter).toEqual(["boolean", false]);
    expect(made.map((m) => m.options.id)).toEqual(["scene3d-landmarks_3d"]);
    map.loadSource("scene3d-buildings");
    expect(map.getLayoutProperty("building_extruded", "visibility")).toBeUndefined();
    // a diffed setStyle with the same scene puts the source and the consumer back and keeps the layer
    map.diffStyle(baseLayers(), { [SCENE3D_METADATA_KEY]: structuredClone(scene) });
    await flush();
    expect(map.addSource).toHaveBeenCalledTimes(2);
    expect(map.ids()).toEqual(expect.arrayContaining(["scene3d-consumer", "scene3d-landmarks_3d"]));
    expect(made).toHaveLength(1);
  });

  it("reads a scene with the entry names before 0.8.0 (lod1, fill3d, landmarks) as the new ones", async () => {
    const landmarks = { position: "place_label", paint: { "fill-3d-color": "#f00" } };
    const current: Scene3dManifest = { ...SCENE, landmarks_3d: landmarks };
    const { building_extruded, building_3d, landmarks_3d, ...rest } = current;
    const old = { ...rest, lod1: building_extruded, fill3d: building_3d, landmarks: landmarks_3d } as Scene3dManifest;
    const build = async (scene: Scene3dManifest) => {
      const map = createMap({ metadata: { [SCENE3D_METADATA_KEY]: scene } });
      const { load, made } = fakeLibrary();
      const control = new Scene3dControl({ library: load });
      control.onAdd(map);
      await flush();
      return { ids: map.ids(), options: made.map((m) => m.options), scene: control.getScene() };
    };
    const fromOld = await build(old);
    expect(fromOld).toEqual(await build(current));
    expect(fromOld.ids).toEqual(expect.arrayContaining(["scene3d-building_extruded", "scene3d-building_3d", "scene3d-landmarks_3d"]));
    expect(fromOld.scene).toEqual(current);
    expect(old).not.toHaveProperty("building_3d"); // the style's scene itself is left as it is
    // a scene with both names: the new one wins
    const both = { ...current, fill3d: { paint: { "fill-3d-color": "#000" } } } as Scene3dManifest;
    expect((await build(both)).options[0].paint).toEqual({ "fill-3d-color": "#eee" });
  });

  it("adjusts the style layers the scene names (style_layers) once the source loads, and puts the style's values back", async () => {
    const fade = ["interpolate", ["linear"], ["zoom"], 15, 1, 15.5, 0.5];
    const scene: Scene3dManifest = {
      ...SCENE,
      landmarks_3d: { paint: {}, style_layers: [{ layers: ["road_label", "place_label", "no_such_layer"], paint: { "text-opacity": fade } }] },
    };
    const map = createMap({ metadata: { [SCENE3D_METADATA_KEY]: scene } });
    map.setPaintProperty("road_label", "text-opacity", 0.8); // a value of the style's own
    const control = new Scene3dControl({ library: fakeLibrary().load });
    control.onAdd(map);
    await flush();
    expect(map.getPaintProperty("place_label", "text-opacity")).toBeUndefined(); // TileJSON not there yet
    map.loadSource("scene3d-buildings");
    expect(map.getLayoutProperty("building_extruded", "visibility")).toBe("none");
    expect(map.getPaintProperty("road_label", "text-opacity")).toEqual(fade);
    expect(map.getPaintProperty("place_label", "text-opacity")).toEqual(fade);
    expect(map.ids()).not.toContain("no_such_layer"); // skipped, nothing added
    // the scene's options never reach the layers
    expect(map.getLayer("scene3d-building_extruded")).not.toHaveProperty("style_layers");
    control.onRemove();
    expect(map.getPaintProperty("road_label", "text-opacity")).toBe(0.8);
    expect(map.getPaintProperty("place_label", "text-opacity")).toBeUndefined();
    expect(map.getLayoutProperty("building_extruded", "visibility")).toBeUndefined();
  });

  it("adjusts them again after a diffed setStyle, and then puts back the new style's values", async () => {
    const scene: Scene3dManifest = { ...SCENE, landmarks_3d: { style_layers: [{ layers: ["place_label"], paint: { "text-opacity": 0.3 } }] } };
    const map = createMap({ metadata: { [SCENE3D_METADATA_KEY]: scene } });
    const control = new Scene3dControl({ library: fakeLibrary().load });
    control.onAdd(map);
    await flush();
    map.loadSource("scene3d-buildings");
    expect(map.getPaintProperty("place_label", "text-opacity")).toBe(0.3);
    // an editor applying an edit: the same scene, the label layer now with an opacity of its own
    const next = baseLayers().map((l) => (l.id === "place_label" ? { ...l, paint: { "text-opacity": 0.9 } } : l));
    map.diffStyle(next, { [SCENE3D_METADATA_KEY]: structuredClone(scene) });
    await flush();
    expect(map.getPaintProperty("place_label", "text-opacity")).toBe(0.3); // the source had loaded: at once
    expect(map.getLayoutProperty("building_extruded", "visibility")).toBe("none");
    control.onRemove();
    expect(map.getPaintProperty("place_label", "text-opacity")).toBe(0.9);
  });

  const LANDMARK = ["==", ["get", "landmark"], 1] as FilterSpecification;
  const FADE = ["interpolate", ["linear"], ["zoom"], 15, 1, 15.5, ["max", 0, ["-", 1, ["/", ["global-state", "pitch"], 45]]]];
  const splitScene = (groups: NonNullable<NonNullable<Scene3dManifest["landmarks_3d"]>["style_layers"]>): Scene3dManifest => ({
    ...SCENE,
    landmarks_3d: { style_layers: groups },
  });

  it("splits the features a filter picks into a copy right above each layer (split), and puts the layers back", async () => {
    const scene = splitScene([{ layers: ["road_label", "place_label", "no_such_layer"], split: { filter: LANDMARK, paint: { "text-opacity": FADE } } }]);
    const map = createMap({ metadata: { [SCENE3D_METADATA_KEY]: scene } });
    const own = ["==", ["get", "class"], "city"];
    map.setFilter("place_label", own);
    map.setPaintProperty("place_label", "text-color", "#123");
    (map.getLayer("place_label") as Layer).metadata = { "maptoolkit:legend": { rank: 1 } };
    const control = new Scene3dControl({ library: fakeLibrary().load });
    control.onAdd(map);
    await flush();
    expect(map.ids()).not.toContain("place_label:landmarks_3d"); // TileJSON not there yet
    map.loadSource("scene3d-buildings");
    const ids = map.ids();
    expect(ids.slice(ids.indexOf("road_label"))).toEqual(["road_label", "road_label:landmarks_3d", "place_label", "place_label:landmarks_3d", "scene3d-rocks"]);
    expect(ids).not.toContain("no_such_layer:landmarks_3d");
    // the copy: the layer as the style has it (its legend tag included), only the picked features, the split's values on top
    expect(map.getLayer("place_label:landmarks_3d")).toEqual({
      id: "place_label:landmarks_3d",
      type: "symbol",
      metadata: { "maptoolkit:legend": { rank: 1 } },
      filter: ["all", own, LANDMARK],
      layout: {},
      paint: { "text-color": "#123", "text-opacity": FADE },
    });
    expect(map.getLayer("road_label:landmarks_3d")?.filter).toEqual(LANDMARK);
    // the layer itself keeps the other features, and its own values
    expect(map.getFilter("place_label")).toEqual(["all", own, ["!", LANDMARK]]);
    expect(map.getFilter("road_label")).toEqual(["!", LANDMARK]);
    expect(map.getPaintProperty("place_label", "text-opacity")).toBeUndefined();
    control.onRemove();
    expect(map.ids().filter((id) => id.includes(":"))).toEqual([]);
    expect(map.getFilter("place_label")).toEqual(own);
    expect(map.getFilter("road_label")).toBeUndefined();
  });

  it("splits again after a diffed setStyle, from the new style's layer", async () => {
    const scene = splitScene([{ layers: ["place_label"], split: { filter: LANDMARK, paint: { "text-opacity": FADE } } }]);
    const map = createMap({ metadata: { [SCENE3D_METADATA_KEY]: scene } });
    const control = new Scene3dControl({ library: fakeLibrary().load });
    control.onAdd(map);
    await flush();
    map.loadSource("scene3d-buildings");
    // an editor applying an edit: the same scene, the label layer now with a colour and a filter of its own
    const own = ["has", "name"];
    const next = baseLayers().map((l) => (l.id === "place_label" ? { ...l, filter: own, paint: { "text-color": "#456" } } : l));
    map.diffStyle(next, { [SCENE3D_METADATA_KEY]: structuredClone(scene) });
    await flush();
    expect(map.ids().filter((id) => id.startsWith("place_label"))).toEqual(["place_label", "place_label:landmarks_3d"]);
    expect(map.getLayer("place_label:landmarks_3d")?.paint).toEqual({ "text-color": "#456", "text-opacity": FADE });
    expect(map.getFilter("place_label:landmarks_3d")).toEqual(["all", own, LANDMARK]);
    expect(map.getFilter("place_label")).toEqual(["all", own, ["!", LANDMARK]]);
    control.onRemove();
    expect(map.ids()).not.toContain("place_label:landmarks_3d");
    expect(map.getFilter("place_label")).toEqual(own);
  });

  it("splits a layer once, keeps a copy the style brings itself, and gives the group's own values to the layer", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const scene = splitScene([
      { layers: ["place_label"], paint: { "text-color": "#f00" }, split: { filter: LANDMARK, paint: { "text-opacity": 0 } } },
      { layers: ["place_label", "road_label"], split: { filter: ["has", "x"] } },
    ]);
    const map = createMap({ metadata: { [SCENE3D_METADATA_KEY]: scene } });
    // a copy already in the style, e.g. from getStyle() of another map with this control
    map.addLayer({ id: "road_label:landmarks_3d", type: "symbol", filter: ["has", "y"] }, "place_label");
    const control = new Scene3dControl({ library: fakeLibrary().load });
    control.onAdd(map);
    await flush();
    map.loadSource("scene3d-buildings");
    expect(map.getPaintProperty("place_label", "text-color")).toBe("#f00");
    expect(map.getLayer("place_label:landmarks_3d")?.paint).toEqual({ "text-opacity": 0 });
    expect(map.getFilter("place_label")).toEqual(["!", LANDMARK]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"place_label" is split more than once'));
    expect(map.getFilter("road_label:landmarks_3d")).toEqual(["has", "y"]);
    expect(map.getFilter("road_label")).toBeUndefined();
    control.onRemove();
    expect(map.ids()).toContain("road_label:landmarks_3d"); // not the control's
    expect(map.getPaintProperty("place_label", "text-color")).toBeUndefined();
    warn.mockRestore();
  });

  it("adjusts nothing while the buildings source does not load, or when the scene names no style layers", async () => {
    const scene: Scene3dManifest = { ...SCENE, landmarks_3d: { style_layers: [{ layers: ["place_label"], paint: { "text-opacity": 0.3 } }] } };
    const map = createMap({ metadata: { [SCENE3D_METADATA_KEY]: scene } });
    new Scene3dControl({ library: fakeLibrary().load }).onAdd(map);
    await flush();
    // no metadata event: a 403 on the TileJSON
    expect(map.getPaintProperty("place_label", "text-opacity")).toBeUndefined();
    expect(map.getLayoutProperty("building_extruded", "visibility")).toBeUndefined();

    const plain = createMap({ metadata: { [SCENE3D_METADATA_KEY]: { ...SCENE, building_3d: { paint: {} } } } });
    new Scene3dControl({ library: fakeLibrary().load }).onAdd(plain);
    await flush();
    plain.loadSource("scene3d-buildings");
    expect(plain.getLayoutProperty("building_extruded", "visibility")).toBeUndefined(); // no list of its own any more
  });

  it("warns once when the map's WebGL context has no multisampling", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { load } = fakeLibrary();
    const withAntialias = (antialias: boolean) =>
      Object.assign(createMap(), { getCanvas: () => ({ getContext: () => ({ getContextAttributes: () => ({ antialias }) }) }) });
    new Scene3dControl({ library: load }).onAdd(withAntialias(true));
    await flush();
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("multisampling"));
    const control = new Scene3dControl({ library: load });
    const map = withAntialias(false);
    control.onAdd(map);
    control.onRemove();
    control.onAdd(map);
    await flush();
    expect(warn.mock.calls.filter(([m]) => String(m).includes("multisampling"))).toHaveLength(1);
    warn.mockRestore();
  });

  it("ignores unknown scene versions", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const map = createMap({ metadata: { [SCENE3D_METADATA_KEY]: { version: 2, source: "x" } } });
    new Scene3dControl({ linesOverTerrain: false, library: fakeLibrary().load }).onAdd(map);
    await flush();
    expect(map.ids().some((id) => id.startsWith("scene3d-"))).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("unsupported scene version 2"));
    warn.mockRestore();
  });

  describe("bridges_3d", () => {
    const SCENE_WITH_BRIDGES: Scene3dManifest = { version: 1, source: "https://example.com/buildings.json", bridges_3d: {} };
    const own = ["==", ["get", "type"], "motorway"];
    const setup = (scene = SCENE_WITH_BRIDGES) => {
      const map = createMap({ metadata: { [SCENE3D_METADATA_KEY]: scene } });
      map.addLayer({ id: "motorway", type: "line", source: "mtk", "source-layer": "road", filter: own }, "road_label");
      map.addLayer({ id: "river", type: "line", source: "mtk", "source-layer": "water" }, "road_label");
      const control = new Scene3dControl({ library: () => new Promise(() => {}) });
      control.onAdd(map as unknown as MaplibreMap);
      return { map, control };
    };
    const filterOf = (map: ReturnType<typeof createMap>, id: string) => map.getLayer(id)?.filter as unknown[] | undefined;

    it("draws the lines the app marks above all decks, from when it marks them", async () => {
      const { map, control } = setup();
      expect(map.ids()).not.toContain("scene3d-app_lines");
      map.addLayer({ id: "route", type: "line", source: "route", metadata: { [ON_BRIDGES_METADATA_KEY]: true } }, "road_label");
      const above = () =>
        map.ids().indexOf("scene3d-app_lines") - Math.max(map.ids().indexOf("scene3d-bridges_3d"), map.ids().indexOf("scene3d-landmark_roads"));
      expect(above()).toBe(1);
      await flush();
      expect(above()).toBe(1);
      expect(map.ids().filter((id) => id === "scene3d-app_lines")).toHaveLength(1);
      control.onRemove();
      expect(map.ids()).not.toContain("scene3d-app_lines");
      expect(map.ids()).toContain("route");
    });

    it("tells once all that is due has been built for tiles that have loaded", async () => {
      const { map, control } = setup();
      let loaded = false;
      Object.assign(map, { isSourceLoaded: () => loaded, areTilesLoaded: () => loaded, isMoving: () => false });
      const layer = map.getLayer("scene3d-bridges_3d") as unknown as { update: () => void; builds: number };
      // The first look at the map builds something, the next one finds nothing new.
      const update = vi.spyOn(layer, "update").mockImplementation(() => void (layer.builds ||= 1));
      const done = vi.fn();
      const idle = control.whenIdle().then(done);
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(update).not.toHaveBeenCalled();
      loaded = true;
      await idle;
      expect(update).toHaveBeenCalledTimes(2);
      // Nor does it wait for ever for a map that is gone.
      loaded = false;
      const gone = control.whenIdle();
      control.onRemove();
      await gone;
    });

    it("lets the layer of the tunnels draw what the app marks in there", () => {
      const { map } = setup({ ...SCENE_WITH_BRIDGES, tunnels_3d: { types: ["motorway"] } } as never);
      const drawBuried = () => (map.getLayer("scene3d-tunnels_3d") as unknown as { drawBuried?: () => void }).drawBuried;
      expect(drawBuried()).toBeUndefined();
      map.addLayer({ id: "route", type: "line", source: "route", metadata: { [ON_BRIDGES_METADATA_KEY]: true } }, "road_label");
      expect(drawBuried()).toBeTypeOf("function");
      expect(map.ids().indexOf("scene3d-app_lines")).toBeGreaterThan(map.ids().indexOf("scene3d-tunnels_3d"));
    });

    it("adds the bridges below the labels", () => {
      const { map } = setup();
      const ids = map.ids();
      expect(ids.indexOf("scene3d-bridges_3d")).toBe(ids.indexOf("road_label") - 1);
    });

    it("loads neither the 3D library nor the buildings for bridges alone", async () => {
      const map = createMap({ metadata: { [SCENE3D_METADATA_KEY]: SCENE_WITH_BRIDGES } });
      const { load } = fakeLibrary();
      new Scene3dControl({ library: load }).onAdd(map as unknown as MaplibreMap);
      await flush();
      expect(map.ids()).toContain("scene3d-bridges_3d");
      expect(load).not.toHaveBeenCalled();
      expect(map.getSource("scene3d-buildings")).toBeFalsy();
    });

    it("takes the bridges out of the road lines only while the map has terrain", () => {
      const { map } = setup();
      expect(filterOf(map, "motorway")).toEqual(own);
      map.setTerrain({ source: "dem" });
      expect(filterOf(map, "motorway")?.[1]).toEqual(own);
      expect(JSON.stringify(filterOf(map, "motorway")?.[2])).toContain('["get","crossing"],"bridge"');
      expect(filterOf(map, "river")).toBeUndefined();
      map.setTerrain({ source: "dem", exaggeration: 2 });
      expect(filterOf(map, "motorway")).toHaveLength(3);
      map.setTerrain(null);
      expect(filterOf(map, "motorway")).toEqual(own);
    });

    it("takes the bridges of the coarser tiles at every zoom, also on a globe", () => {
      const { map } = setup();
      map.setTerrain({ source: "dem" });
      const taken = filterOf(map, "motorway");
      expect(taken).not.toEqual(own);
      Object.assign(map, { getProjection: () => ({ type: "globe" }) });
      map.setZoom(8);
      expect(filterOf(map, "motorway")).toEqual(taken);
    });

    it("takes the outlines of bridges off the ground as well, and no other area", () => {
      const { map, control } = setup();
      const area = ["==", ["get", "type"], "bridge"];
      control.setEnabled(false);
      map.addLayer({ id: "bridge_area", type: "fill", source: "mtk", "source-layer": "road", filter: area }, "road_label");
      map.addLayer({ id: "square", type: "fill", source: "mtk", "source-layer": "road", filter: own }, "road_label");
      control.setEnabled(true);
      map.setTerrain({ source: "dem" });
      expect(filterOf(map, "bridge_area")).toEqual(["all", area, ["!", ["all", [">=", ["zoom"], 13], area]]]);
      expect(filterOf(map, "square")).toEqual(own);
      map.setTerrain(null);
      expect(filterOf(map, "bridge_area")).toEqual(area);
    });

    it("puts the road lines back when the scene goes", () => {
      const { map, control } = setup();
      map.setTerrain({ source: "dem" });
      control.setEnabled(false);
      expect(filterOf(map, "motorway")).toEqual(own);
      expect(map.ids()).not.toContain("scene3d-bridges_3d");
    });

    it("takes bridges and lifts out of the same lines", () => {
      const { map, control } = setup({ ...SCENE_WITH_BRIDGES, lifts_3d: { types: ["gondola"] } });
      expect(map.ids()).toContain("scene3d-lifts_3d");
      map.setTerrain({ source: "dem" });
      const without = JSON.stringify(filterOf(map, "motorway")?.[2]);
      expect(without).toContain('"bridge"');
      expect(without).toContain('["gondola"]');
      // In the tiles of every zoom.
      expect(without.slice(without.indexOf('"aerialway"') - 60)).not.toContain('"zoom"');
      control.setEnabled(false);
      expect(filterOf(map, "motorway")).toEqual(own);
      expect(map.ids()).not.toContain("scene3d-lifts_3d");
    });

    it("takes the tunnels out of the lines too, and puts theirs where the buildings go", () => {
      const { map, control } = setup({
        ...SCENE_WITH_BRIDGES,
        tunnels_3d: { types: ["motorway"] },
        gltf: [],
        building_3d: { position: "place_label" },
      } as never);
      expect(map.ids()[map.ids().indexOf("scene3d-tunnels_3d") + 1]).toBe("place_label");
      map.setTerrain({ source: "dem" });
      expect(JSON.stringify(filterOf(map, "motorway")?.[2])).toContain('"tunnel"');
      control.setEnabled(false);
      expect(filterOf(map, "motorway")).toEqual(own);
      expect(map.ids()).not.toContain("scene3d-tunnels_3d");
    });

    it("leaves the tunnels of paths and service roads in the lines: whether they are below the ground depends on the terrain", () => {
      const { map } = setup({ ...SCENE_WITH_BRIDGES, tunnels_3d: {}, gltf: [] } as never);
      map.setTerrain({ source: "dem" });
      const without = filterOf(map, "motorway")?.[2] as unknown[];
      const tunnels = JSON.stringify((without[1] as unknown[]).find((f) => JSON.stringify(f).includes('"tunnel"')));
      expect(tunnels).toContain('"track"');
      for (const type of ["path", "steps", "service"]) expect(tunnels).not.toContain(`"${type}"`);
    });

    describe("lines without models", () => {
      const ids = ["scene3d-tunnels_3d", "scene3d-bridges_3d", "scene3d-lifts_3d"];
      const shown = (scene: unknown, options = {}) => {
        const map = createMap({ metadata: scene ? { [SCENE3D_METADATA_KEY]: scene } : {} });
        map.addLayer({ id: "motorway", type: "line", source: "mtk", "source-layer": "road", filter: own }, "road_label");
        const { load } = fakeLibrary();
        const control = new Scene3dControl({ library: load, ...options });
        control.onAdd(map as unknown as MaplibreMap);
        return { map, control, load, lifted: ids.filter((id) => map.ids().includes(id)) };
      };

      it("leave the ground in a style that has nothing in 3D", () => {
        const { map, control, load, lifted } = shown(undefined);
        expect(lifted).toEqual(ids);
        expect(control.getScene()).toBeNull();
        expect(load).not.toHaveBeenCalled();
        expect(filterOf(map, "motorway")).toEqual(own);
        map.setTerrain({ source: "dem" });
        expect(JSON.stringify(filterOf(map, "motorway")?.[2])).toContain('"tunnel"');
        map.setPitch(20);
        expect(map.globalState.pitch).toBeUndefined();
        control.setEnabled(false);
        expect(filterOf(map, "motorway")).toEqual(own);
        expect(map.ids().filter((id) => id.startsWith("scene3d-"))).toEqual([]);
      });

      it("stay on the ground where anything of the style is in 3D, or on request", () => {
        const source = "https://example.com/buildings.json";
        expect(shown({ version: 1, source, landmarks_3d: {} }).lifted).toEqual([]);
        expect(shown({ version: 1, source, building_extruded: {} }).lifted).toEqual([]);
        expect(shown({ version: 1, source, lifts_3d: {} }).lifted).toEqual(["scene3d-lifts_3d"]);
        expect(shown({ version: 1, source, gltf: [] }).lifted).toEqual(ids);
        expect(shown(undefined, { linesOverTerrain: false }).lifted).toEqual([]);
        expect(shown(undefined, { scene: null }).lifted).toEqual([]);
      });
    });

    describe("labels", () => {
      const spacing = ["interpolate", ["linear"], ["zoom"], 10, 100, 19, 600];
      const withLabels = () => {
        const result = setup();
        const { map, control } = result;
        control.setEnabled(false);
        map.addLayer(
          { id: "arrow", type: "symbol", source: "mtk", "source-layer": "road", filter: own, layout: { "symbol-placement": "line" } },
          "place_label",
        );
        const text = { "symbol-placement": "line", "symbol-spacing": spacing, "text-field": ["get", "name"], "text-pitch-alignment": "viewport" };
        map.addLayer({ id: "name", type: "symbol", source: "mtk", "source-layer": "road_label", layout: text }, "place_label");
        map.addLayer({ id: "junction", type: "symbol", source: "mtk", "source-layer": "road_label", layout: { "text-field": "x" } }, "place_label");
        control.setEnabled(true);
        return result;
      };
      const copies = (map: ReturnType<typeof createMap>) => map.ids().filter((id) => id.startsWith("scene3d-bridges_3d:"));

      it("copies the symbols along roads for the decks, above the style's own, while the map has terrain", () => {
        const { map } = withLabels();
        expect(copies(map)).toEqual([]);
        map.setTerrain({ source: "dem" });
        expect(copies(map)).toEqual(["scene3d-bridges_3d:blocker", "scene3d-bridges_3d:arrow", "scene3d-bridges_3d:name"]);
        expect(map.ids().indexOf("scene3d-bridges_3d:blocker")).toBe(map.ids().indexOf("name") + 1);
        const name = map.getLayer("scene3d-bridges_3d:name")!;
        expect(name).toMatchObject({ source: "scene3d-deck_labels", minzoom: 13 });
        expect(name["source-layer"]).toBeUndefined();
        expect(name.layout).toEqual({
          "symbol-placement": "line-center",
          "symbol-height-anchor": "absolute",
          "symbol-height-offset": ["get", "scene3d_height"],
          "text-field": ["get", "name"],
          "text-pitch-alignment": "map",
        });
        // The arrows of a bridge are features of their own: gone from the ground, while the copy keeps the style's filter.
        expect(JSON.stringify(filterOf(map, "arrow"))).toContain('["get","crossing"],"bridge"');
        expect(filterOf(map, "scene3d-bridges_3d:arrow")?.[1]).toEqual(own);
        expect(JSON.stringify(filterOf(map, "scene3d-bridges_3d:arrow"))).not.toContain("crossing");
        expect(filterOf(map, "name")).toBeUndefined();
        map.setTerrain(null);
        expect(copies(map)).toEqual([]);
        expect(map.getSource("scene3d-deck_labels")).toBeUndefined();
        expect(filterOf(map, "arrow")).toEqual(own);
      });

      it("puts them back after a diffed setStyle", () => {
        const { map } = withLabels();
        map.setTerrain({ source: "dem" });
        const style = map.getStyle() as unknown as { layers: Layer[]; metadata: Record<string, unknown> };
        map.diffStyle(
          style.layers.filter((l) => l.type !== "custom" && !l.id.startsWith("scene3d-")).map((l) => (l.id === "arrow" ? { ...l, filter: own } : l)),
          style.metadata,
        );
        expect(copies(map)).toHaveLength(3);
        expect(JSON.stringify(filterOf(map, "arrow"))).toContain('["get","crossing"],"bridge"');
      });
    });

    it("leaves a scene without the entry alone", () => {
      const { map } = setup({ version: 1, source: "https://example.com/buildings.json", building_extruded: {} });
      map.setTerrain({ source: "dem" });
      expect(filterOf(map, "motorway")).toEqual(own);
      expect(map.ids()).not.toContain("scene3d-bridges_3d");
    });
  });
});
