import { Evented, getVersion } from "maplibre-gl";
import type {
  ControlPosition,
  CustomLayerInterface,
  FilterSpecification,
  GeoJSONSource,
  IControl,
  LayerSpecification,
  LineLayerSpecification,
  Map as MaplibreMap,
  MapLibreEvent,
  MapSourceDataEvent,
  SymbolLayerSpecification,
} from "maplibre-gl";
import type { Remote } from "./MeshLayer";
import type { BuildKind } from "./worker/protocol";
import BuildWorker from "./worker/worker?worker&inline";
import { AppLines, hasAppLines } from "./appLines/AppLines";
import { BridgeLayer } from "./bridges/BridgeLayer";
import { TunnelLayer } from "./tunnels/TunnelLayer";
import type { FarGift, FarWant } from "./tunnels/far";
import { isCoveredKind, TUNNEL_KINDS, tunnelFilter, type TunnelKind, type TunnelPart } from "./tunnels/types";
import { LandmarkLayer } from "./landmarks/LandmarkLayer";
import { DECK_LAYER, MODEL_ZOOM, ON_LANDMARK, type LandmarkOptions } from "./landmarks/decks";
import { LiftLayer } from "./lifts/LiftLayer";
import { DEFAULT_LIFTS, LIFT_PROFILES, liftFilter, type LiftKind, type LiftPart } from "./lifts/types";
import { BLOCKER, LABEL_HEIGHT, LABEL_KIND, LABEL_SOURCE, LABEL_ZOOM, SPACING_PX, type DeckLabels } from "./bridges/labels";
import { GroundLines, type GroundCut } from "./groundLines";
import { canLiftSymbols, LineLabels } from "./lineLabels";
import { Names, NAME_ZOOMS } from "./names";
import { loadFar } from "./farTiles";
import { keepTextures } from "./groundTextures";
import { Takeover } from "./RoadLayer";
import { StyleLines } from "./styleLines";
import { BridgeAreaColor } from "./bridges/deckColor";
import { plain, RemoteBuilds, type RemoteLayer } from "./worker/client";
import { BRIDGE_PROFILES, bridgeAreaFilter, bridgeFilter, farZoom, type BridgeColors, type BridgeKind } from "./bridges/types";

/** How often (ms) `whenIdle` looks. */
const POLL_MS = 10;

/** Root metadata key under which a Maptoolkit style carries its 3D scene. */
export const SCENE3D_METADATA_KEY = "maptoolkit:scene3d";

/**
 * Where a layer of the scene goes: under the style's labels (`"below-labels"`, the default: right below its first
 * symbol layer), on top of everything (`"top"`), or right below the style layer with that id. The position only
 * decides what draws over the 3D among symbol layers (labels, icons); fills and lines always end up under it. A
 * layer id the style lacks falls back to `"below-labels"`.
 */
export type Scene3dPosition = "below-labels" | "top" | (string & {});

type Expression = unknown;
type SourceLayerSpecification = LayerSpecification & { source: string; "source-layer"?: string };

/** One glTF vegetation layer: maplibre-3d-layers `GltfLayer` options, `models` as ids of the scene's model library. */
export interface Scene3dGltfLayer {
  id: string;
  position?: Scene3dPosition;
  /** Model ids from {@link Scene3dManifest.models}; all of them when missing. */
  models?: string[];
  source: string;
  "source-layer"?: string;
  filter?: FilterSpecification;
  minzoom?: number;
  maxzoom?: number;
  layout?: Record<string, Expression>;
  paint?: Record<string, Expression>;
  lighting?: { ambient?: number; directional?: number; environment?: number };
  maxInstances?: number;
  doubleSided?: boolean;
}

/**
 * Style layers a part of the scene adjusts while it shows: one `layout` / `paint` value for several layers of the
 * style (e.g. hide the style's own 3D buildings, fade the labels inside a landmark). Applied once the buildings source
 * has loaded, put back when the part goes. Layers the style lacks are skipped.
 */
export interface Scene3dStyleLayers {
  layers: string[];
  layout?: Record<string, Expression>;
  paint?: Record<string, Expression>;
  /** Moves some features of these layers into copies of the layers while the part shows, see {@link Scene3dSplit}. */
  split?: Scene3dSplit;
}

/**
 * `split` of a `style_layers` group: the features `filter` picks move out of each layer into a copy of it, with the id
 * `<layer id>:<part>` (e.g. `poi_generic_label_rank_4:landmarks_3d`), right above the layer. The copy is the layer as
 * the style has it, `metadata` included, with `layout` / `paint` on top; the layer itself keeps the other features.
 * The copy keeps the metadata so that what reads a layer's tag (the legend, an app naming a tapped label's kind) finds
 * it under the copy's id too; the legend groups by the tag's entry, not by layer, so it lists nothing twice.
 * A value that only the moved features need, such as a fade of the labels inside a landmark, then needs no
 * `["get", …]`: with `["global-state", …]` beside a `["get", …]` MapLibre parses the whole source again on every change
 * of the state. The group's own `layout` / `paint` still go to the layer itself. Expression filters only. A layer is
 * split once: a later group that splits it again is skipped with a console warning.
 */
export interface Scene3dSplit {
  filter: FilterSpecification;
  layout?: Record<string, Expression>;
  paint?: Record<string, Expression>;
}

/** The 3D scene of a style, `metadata["maptoolkit:scene3d"]` (version 1). Values are plain MapLibre / maplibre-3d-layers options. */
export interface Scene3dManifest {
  version: 1;
  /** TileJSON URL of the buildings source, without api_key. */
  source: string;
  /** `fill-extrusion` on the source layer `buildings2d`. */
  building_extruded?: {
    position?: Scene3dPosition;
    minzoom?: number;
    maxzoom?: number;
    filter?: FilterSpecification;
    paint?: Record<string, Expression>;
    layout?: Record<string, Expression>;
    style_layers?: Scene3dStyleLayers[];
  };
  /**
   * `Fill3DLayer` on the source layer `buildings3d`. With `extrusion` it also extrudes the 2D footprints of a source
   * layer of the same tiles (maplibre-3d-layers ≥ 0.6.0, experimental), so that they get its shading and fake ambient
   * occlusion; leave the same footprints out of `building_extruded` where it does, by a filter on the tile zoom (not
   * `maxzoom`).
   */
  building_3d?: {
    position?: Scene3dPosition;
    filter?: FilterSpecification;
    paint?: Record<string, Expression>;
    extrusion?: { "source-layer": string; filter?: FilterSpecification; height?: Expression; base?: Expression };
    style_layers?: Scene3dStyleLayers[];
  };
  /**
   * The landmarks in the source layer `buildings3d`, as a `Fill3DLayer` of their own: with their own paint and their
   * own place among the style's layers. `filter` picks them (default `["==", ["get", "source"], "landmark"]`), and
   * `building_3d` then leaves those features out.
   */
  landmarks_3d?: { position?: Scene3dPosition; filter?: FilterSpecification; paint?: Record<string, Expression>; style_layers?: Scene3dStyleLayers[] };
  /**
   * Generic 3D bridges for the style's roads and railways while the map has terrain, instead of their lines on the
   * ground. Drawn by the control itself from the tiles of `source` (default `"mtk"`, source layer `"road"`). The style's
   * arrows, names and shields along these roads move onto the decks (MapLibre GL JS ≥ 6.6).
   */
  bridges_3d?: {
    position?: Scene3dPosition;
    source?: string;
    "source-layer"?: string;
    /** Source layer of the roads' names and shields (default `"road_label"`). */
    "label-layer"?: string;
    /** `false` leaves out the decks and piers: only the style's own lines, over the terrain (default `true`). */
    models?: boolean;
    /** The kinds to build, values of the tiles' `type`; all the control knows when missing. */
    types?: BridgeKind[];
    /**
     * Zoom of the map and of its tiles from which on bridges have decks and piers (default 14). In coarser tiles the
     * larger roads and railways are the style's own lines at the height of the bridge; the first of them have a deck one
     * zoom earlier in the distance of a tilted map.
     */
    tile_zoom?: number;
    /**
     * CSS colours that replace the defaults: that of the style's layer `road_bridge_area`, as it looks on the flat map,
     * and a grey for `steel`. `deck` is one for the decks of all kinds; those per kind (`motorway`, `ramp`, `ballast`,
     * `path`, `rail`), which styles still bring, are no longer read.
     */
    colors?: BridgeColors & Partial<Record<"motorway" | "ramp" | "ballast" | "path" | "rail", string>>;
  };
  /**
   * The style's aerial lifts in 3D while the map has terrain, instead of their lines on the ground: ropes on pylons with
   * cabins, chairs or bars. Also drawn by the control itself from the tiles of `source`.
   */
  lifts_3d?: {
    position?: Scene3dPosition;
    source?: string;
    "source-layer"?: string;
    /** `false` leaves out the pylons, ropes and cabins: only the style's own lines, over the terrain (default `true`). */
    models?: boolean;
    /** The kinds to build, values of the tiles' `subtype`; all but the drag lifts when missing, which the styles only show with the pistes. */
    types?: LiftKind[];
    /** Zoom of the tiles (not of the map) from which on their lifts are built (default 14); in coarser ones they are only lines over the terrain. */
    tile_zoom?: number;
    /** CSS colours that replace the defaults. */
    colors?: Partial<Record<LiftPart, string>>;
  };
  /**
   * The style's tunnels under the ground while the map has terrain, instead of on top of it: a portal where the road runs
   * into a slope, and between the portals the style's own lines, which shine through the ground.
   */
  tunnels_3d?: {
    position?: Scene3dPosition;
    source?: string;
    "source-layer"?: string;
    /** `false` leaves out the portals: only the style's own lines, under the terrain (default `true`). */
    models?: boolean;
    /** The kinds to build, values of the tiles' `type`; all when missing. Paths, stairs and service roads only where the terrain rises over them. */
    types?: TunnelKind[];
    /** Zoom of the tiles (not of the map) from which on their tunnels are built (default 14); the long ones of larger roads and railways are in coarser tiles, too. */
    tile_zoom?: number;
    /** Opacity of the lines on top of the style's own (default 1); `0` leaves only the portals. */
    opacity?: number;
    /** CSS colours that replace the defaults. */
    colors?: Partial<Record<TunnelPart, string>>;
  };
  /** @deprecated The name of `building_extruded` before 0.8.0, still read when `building_extruded` is missing. */
  lod1?: Scene3dManifest["building_extruded"];
  /** @deprecated The name of `building_3d` before 0.8.0, still read when `building_3d` is missing. */
  fill3d?: Scene3dManifest["building_3d"];
  /** @deprecated The name of `landmarks_3d` before 0.8.0, still read when `landmarks_3d` is missing. */
  landmarks?: Scene3dManifest["landmarks_3d"];
  /** Model library of the vegetation: id → glTF/glb URL. */
  models?: Record<string, string>;
  gltf?: Scene3dGltfLayer[];
}

/** What the control needs from `@maptoolkit/maplibre-3d-layers`. */
export interface Scene3dLibrary {
  Fill3DLayer: new (options: Record<string, unknown>) => CustomLayerInterface;
  GltfLayer: new (options: Record<string, unknown>) => CustomLayerInterface;
}

export interface Scene3dControlOptions {
  /** Maptoolkit API key, added to the buildings source URL as `api_key`. */
  apiKey?: string;
  /**
   * The scene to show. Left out: the one the current style names in `metadata["maptoolkit:scene3d"]`,
   * re-read on every style change. A manifest or its URL replaces it; `null` shows none.
   */
  scene?: Scene3dManifest | string | null;
  /**
   * Whether bridges, tunnels and aerial lifts leave the ground on terrain where nothing of the style is in 3D: no
   * buildings, landmarks, bridges, tunnels or lifts in its scene, or no scene at all. They are then the lines of the
   * style over and under the terrain, without models (default `true`). Needs the source `mtk` of a Maptoolkit style.
   */
  linesOverTerrain?: boolean;
  /** Show the scene right away (default `true`). */
  enabled?: boolean;
  /** Add a 3D button that switches the scene on and off (default `false`: the control has no UI). */
  button?: boolean;
  /** The 3D library is loaded once the map reaches this zoom; the buildings source has no tiles below 12 (default `12`). */
  minzoom?: number;
  /** Base for relative model URLs (default the document's base URL). */
  modelBase?: string;
  /** Loads `@maptoolkit/maplibre-3d-layers` (default a dynamic import of the package). Pass another loader for its standalone build or a CDN. */
  library?: () => Promise<Scene3dLibrary>;
  /**
   * Build bridges, tunnels and lifts in a Web Worker, so that the map does not stutter meanwhile (default `true`). Where
   * the page allows no worker from a `blob:` URL the control does it on the map's own thread, as with `false`.
   */
  worker?: boolean;
  /** Prefix of the source and layer ids the control adds (default `"scene3d-"`). */
  idPrefix?: string;
}

/** Fired via `control.on("scene.change", ...)` whenever the shown scene is (re)built or removed. */
export type Scene3dControlEventType = {
  "scene.change": MapLibreEvent<"scene.change"> & { scene: Scene3dManifest | null };
};

type ResolvedOptions = Required<Omit<Scene3dControlOptions, "apiKey" | "scene" | "modelBase">> & Pick<Scene3dControlOptions, "apiKey" | "modelBase">;

const DEFAULTS: Omit<ResolvedOptions, "library"> = {
  enabled: true,
  linesOverTerrain: true,
  worker: true,
  button: false,
  minzoom: 12,
  idPrefix: "scene3d-",
};

const CUBE_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2 3 7v10l9 5 9-5V7l-9-5Zm0 2.3L18.7 8 12 11.7 5.3 8 12 4.3ZM5 9.7l6 3.3v6.7l-6-3.4V9.7Zm8 10V13l6-3.3v6.6l-6 3.4Z"/></svg>';

// MapLibre's Style is private API; the control only reads whether it has loaded and its identity.
type StyleHandle = { _loaded?: boolean } | undefined;
const styleOf = (map: MaplibreMap) => (map as unknown as { style?: StyleHandle }).style;
/** Compares scenes across style updates: the metadata comes as a new object each time. */
const sceneKeyOf = (scene: Scene3dManifest | null) => (scene ? JSON.stringify(scene) : null);
/**
 * The scene with the entry names of 0.8.0: `lod1`, `fill3d` and `landmarks` read as `building_extruded`, `building_3d`
 * and `landmarks_3d`; where a scene has both, the new name wins. A scene without the old names comes back as it is.
 */
function withCurrentNames(scene: Scene3dManifest): Scene3dManifest {
  const { lod1, fill3d, landmarks, ...rest } = scene;
  if (!lod1 && !fill3d && !landmarks) return scene;
  return {
    ...rest,
    building_extruded: rest.building_extruded ?? lod1,
    building_3d: rest.building_3d ?? fill3d,
    landmarks_3d: rest.landmarks_3d ?? landmarks,
  };
}
/** Whether a scene draws buildings. */
const hasBuildings = (scene: Scene3dManifest) => !!(scene.building_extruded || scene.building_3d);
/** Whether a scene needs the 3D library. Bridges, tunnels and lifts are drawn without it. */
const usesLibrary = (scene: Scene3dManifest) => !!(scene.building_3d || scene.landmarks_3d || scene.gltf?.length);
/** The source that bridges, tunnels and lifts come from. */
const ROADS_SOURCE = "mtk";
/** What a style without anything in 3D gets on terrain, see `linesOverTerrain`. */
const LINES_ONLY: Partial<Scene3dManifest> = {
  bridges_3d: { models: false },
  tunnels_3d: { models: false },
  lifts_3d: { models: false, types: Object.keys(LIFT_PROFILES) as LiftKind[] },
};
const isFlat = (scene: Scene3dManifest | null) => !scene || !(usesBuildingsSource(scene) || scene.bridges_3d || scene.tunnels_3d || scene.lifts_3d);
/** Whether a scene reads the buildings source: for its buildings or its landmarks. */
const usesBuildingsSource = (scene: Scene3dManifest) => hasBuildings(scene) || !!scene.landmarks_3d;
/** Whether the models of the landmarks are on the map, in their own look or in that of the buildings. */
const drawsLandmarks = (scene: Scene3dManifest) => !!(scene.landmarks_3d || scene.building_3d);
/** The style layer groups the scene's parts adjust while they show (`style_layers` of every entry), with the part's name. */
const styleLayersOf = (scene: Scene3dManifest) =>
  (["building_extruded", "building_3d", "landmarks_3d"] as const).flatMap((part) => (scene[part]?.style_layers ?? []).map((group) => ({ part, group })));
/** Whether the scene adjusts style layers: once its buildings source has loaded. */
const adjustsStyleLayers = (scene: Scene3dManifest) => usesBuildingsSource(scene) && styleLayersOf(scene).length > 0;
/** The landmarks among the features of the source layer `buildings3d`, unless the scene names another filter. */
const LANDMARKS_FILTER = ["==", ["get", "source"], "landmark"] as unknown as FilterSpecification;
/** The kinds of bridge the control knows, most important first. */
const BRIDGE_KINDS = Object.keys(BRIDGE_PROFILES) as BridgeKind[];
/** `bridges_3d` with its defaults, for what both the 3D layer and the style's lines need. */
function bridgesOf(scene: Scene3dManifest) {
  const { source = ROADS_SOURCE, "source-layer": sourceLayer = "road", types = BRIDGE_KINDS, tile_zoom: tileZoom = 14 } = scene.bridges_3d ?? {};
  return { source, sourceLayer, tileZoom, kinds: BRIDGE_KINDS.filter((k) => types.includes(k)) };
}
/** `lifts_3d` with its defaults. */
function liftsOf(scene: Scene3dManifest) {
  const { source = ROADS_SOURCE, "source-layer": sourceLayer = "road", types = DEFAULT_LIFTS, tile_zoom: tileZoom = 14 } = scene.lifts_3d ?? {};
  return { source, sourceLayer, tileZoom, kinds: (Object.keys(LIFT_PROFILES) as LiftKind[]).filter((k) => types.includes(k)) };
}
/** `tunnels_3d` with its defaults. */
function tunnelsOf(scene: Scene3dManifest) {
  const { source = ROADS_SOURCE, "source-layer": sourceLayer = "road", types = TUNNEL_KINDS, tile_zoom: tileZoom = 14 } = scene.tunnels_3d ?? {};
  return { source, sourceLayer, tileZoom, kinds: TUNNEL_KINDS.filter((k) => types.includes(k)) };
}
/** `symbol-height-offset`, which puts symbols onto a deck, came with MapLibre GL JS 6.6. */
const hasSymbolHeight = () => {
  const [major, minor] = getVersion().split(".").map(Number);
  return major > 6 || (major === 6 && minor >= 6);
};
/** How many zooms later the symbols of a layer get closer than those of `SPACING_PX`, by the largest spacing it names. */
function spacingZooms(spacing: unknown = 250): number {
  const largest = Array.isArray(spacing) ? Math.max(...spacing.slice(3).filter((v): v is number => typeof v === "number")) : Number(spacing);
  return Number.isFinite(largest) && largest > 0 ? Math.round(Math.log2(largest / SPACING_PX)) : 0;
}
const NO_LABELS: DeckLabels = { type: "FeatureCollection", features: [] };
/** Whether a filter has the syntax from before expressions, which cannot be combined with one. */
function isLegacyFilter(filter: unknown): boolean {
  if (!Array.isArray(filter)) return false;
  const [op, ...args] = filter as [string, ...unknown[]];
  if (op === "all" || op === "any") return args.some(isLegacyFilter);
  if (["none", "!in", "!has"].includes(op)) return true;
  return ["==", "!=", "<", "<=", ">", ">=", "in"].includes(op) && typeof args[0] === "string" && !args.some(Array.isArray);
}
/** The map's layer property methods for names that come from the style; MapLibre's types only know its own names. */
type StyleProps = {
  getLayoutProperty(id: string, name: string): unknown;
  getPaintProperty(id: string, name: string): unknown;
  setLayoutProperty(id: string, name: string, value: unknown): unknown;
  setPaintProperty(id: string, name: string, value: unknown): unknown;
};
const styleProps = (map: MaplibreMap) => map as unknown as StyleProps;
/** A part's options for its layer: without the scene's own keys, which are no layer options. */
function layerOptions<T extends { position?: Scene3dPosition; style_layers?: Scene3dStyleLayers[] }>(part: T): Omit<T, "position" | "style_layers"> {
  const options = { ...part };
  delete options.position;
  delete options.style_layers;
  return options;
}

/**
 * A MapLibre GL JS control plugin that adds the 3D scene of a Maptoolkit style: 3D buildings
 * (a `fill-extrusion` plus maplibre-3d-layers' `Fill3DLayer`), the landmarks among them (a `Fill3DLayer`
 * of their own) and glTF vegetation (`GltfLayer`).
 *
 * The scene comes from the style itself (`metadata["maptoolkit:scene3d"]`, written by style-family-js),
 * so a style switch brings its own scene. The control keeps the tilt in the global state `pitch`
 * that the scene's opacity fades read, puts the layers under the style's labels, rebuilds them after
 * a style change and loads the 3D library only when the map gets close enough. A terrain that is
 * switched on, off or changed leaves the 3D layers as they are: they move onto it themselves.
 */
export class Scene3dControl extends Evented<Scene3dControlEventType> implements IControl {
  readonly options: ResolvedOptions;

  private map?: MaplibreMap;
  private container?: HTMLElement;
  private button?: HTMLButtonElement;
  private enabled: boolean;
  /** undefined: the style's own scene. */
  private override: Scene3dManifest | null | undefined;
  private scene: Scene3dManifest | null = null;
  /** Whether that is not the style's scene but only what lifts its lines off the ground. */
  private linesOnly = false;
  private lib?: Scene3dLibrary;
  private libPromise?: Promise<Scene3dLibrary>;
  private custom: CustomLayerInterface[] = [];
  private native: string[] = [];
  /** The style's own values of the layer properties the scene adjusts, by `layout|paint|filter` + layer id + property. */
  private adjusted = new Map<string, { id: string; kind: "layout" | "paint" | "filter"; property: string; value: unknown }>();
  /** The copies of style layers that `split` added (`<layer id>:<part>`). */
  private copies: string[] = [];
  private loadedStyle: StyleHandle = undefined;
  private pitch: number | null = null;
  private building = false;
  private generation = 0;
  private warned = new Set<string>();
  /** The bridges and lifts, and which of the style's lines each of them replaces. */
  private terrainLayers: { layer: BridgeLayer | LiftLayer | TunnelLayer | LandmarkLayer; source: string; sourceLayer: string; filter: FilterSpecification }[] =
    [];
  /** The symbols for the decks of the bridges, and the layers that draw them: copies of the style's with other heights. */
  private deckLabels = NO_LABELS;
  private labelLayers: string[] = [];
  /** Whether there was a road on a landmark yet. */
  private landmarkLabels = false;
  /** The ways on the ground that the decks of the bridges take over beyond their ends. */
  private groundLines?: GroundLines;
  /** What the ground keeps of the names along tunnels, far bridges and lifts, and the symbols that go up or down to these. */
  private groundNames?: GroundLines;
  private lineLabels?: LineLabels;
  private names?: Names;
  /** Gives MapLibre back how it renews the ground, see `keepTextures`. */
  private dropTextures?: () => void;
  private takeover?: Takeover;
  /** The lines of the app on the decks. */
  private appLines?: AppLines;
  /** The source that has the decks of the landmarks, see keepDecks. */
  private decksSource?: string;
  /** The style's line layers (and those with arrows or the outlines of bridges) that leave out what is drawn in 3D. */
  private replacedLines: { id: string; without: unknown[] }[] = [];
  /** The style's own lines per source layer, for what is drawn in 3D as the style draws it. */
  private styleLines = new Map<string, { key: string; lines: StyleLines }>();
  /** Whether the style may have changed since they were read. */
  private staleLines = new Set<string>();
  /** Counts the changes of the style. */
  private styleCount = 0;
  private areaColor?: BridgeAreaColor;
  /** The worker that builds for the layers on the terrain. */
  private remote?: RemoteBuilds;
  /** Stops waiting for the buildings source (see adjustOnceBuildingsLoad). */
  private stopWaiting?: () => void;
  /** The scene last read from the style or override (also an unsupported one), and as JSON; null for none. */
  private sceneRef: Scene3dManifest | null = null;
  private sceneKey: string | null = null;
  /** Whether the buildings source of the current scene has loaded (its TileJSON answered). */
  private sourceOk = false;
  /** The position each custom layer was added with (`"below-labels"` when the scene names none). */
  private customPosition = new Map<string, Scene3dPosition>();

  constructor(options: Scene3dControlOptions = {}) {
    super();
    const { scene, ...rest } = options;
    this.options = {
      ...DEFAULTS,
      library: () => import("@maptoolkit/maplibre-3d-layers") as unknown as Promise<Scene3dLibrary>,
      ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)),
    } as ResolvedOptions;
    this.enabled = this.options.enabled;
    if (scene !== undefined) void this.setScene(scene);
  }

  getDefaultPosition(): ControlPosition {
    return "top-right";
  }

  onAdd(map: MaplibreMap): HTMLElement {
    this.map = map;
    const container = document.createElement("div");
    container.className = "maplibregl-ctrl maplibregl-ctrl-group maplibre-scene3d-control";
    if (this.options.button) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "maplibre-scene3d-control-toggle";
      button.title = "3D";
      button.setAttribute("aria-label", "3D");
      button.innerHTML = CUBE_ICON;
      button.addEventListener("click", () => this.setEnabled(!this.enabled));
      container.appendChild(button);
      this.button = button;
      this.showState();
    } else {
      container.classList.add("maplibre-scene3d-control-hidden");
    }
    this.container = container;

    // Multisampling is decided when the map creates its WebGL context; a control added later cannot switch it on.
    // Without it the buildings and trees get hard, pixelated edges, and the far trees lose their soft leaf edges.
    const canvas = map.getCanvas?.();
    const gl = canvas?.getContext?.("webgl2") ?? canvas?.getContext?.("webgl");
    if (gl && (gl as WebGLRenderingContext).getContextAttributes?.()?.antialias === false) {
      this.warnOnce(
        "antialias",
        "Scene3dControl: the map's WebGL context has no multisampling, so the 3D buildings and trees get pixelated edges. Create the map with canvasContextAttributes: { antialias: true }.",
      );
    }

    this.dropTextures = keepTextures(map, (source) => !!this.groundLines?.isWaiting(source));
    map.on("style.load", this.onStyleLoad);
    map.on("styledata", this.onStyleData);
    map.on("pitch", this.syncPitch);
    map.on("zoomend", this.onZoom);
    map.on("terrain", this.onTerrain);
    map.on("sourcedata", this.onSourceData);
    // Added to a map whose style has already loaded: no style.load will come for it.
    if (styleOf(map)?._loaded) this.onStyleLoad();
    return container;
  }

  onRemove(): void {
    const map = this.map;
    if (!map) return;
    this.teardown(true);
    this.dropTextures?.();
    map.off("style.load", this.onStyleLoad);
    map.off("styledata", this.onStyleData);
    map.off("pitch", this.syncPitch);
    map.off("zoomend", this.onZoom);
    map.off("terrain", this.onTerrain);
    map.off("sourcedata", this.onSourceData);
    this.remote?.destroy();
    this.remote = undefined;
    this.container?.remove();
    this.container = this.button = undefined;
    this.map = undefined;
    this.loadedStyle = undefined;
  }

  /**
   * Replace the style's scene: a manifest, the URL of one, `null` for none, or `undefined` to go back
   * to the style's own scene. The same scene again keeps the layers.
   *
   * MapLibre ignores a diffed `setStyle` that changes nothing but the metadata, so a scene that changes
   * on its own never reaches the control that way; pass it here (or use `setStyle` with `diff: false`).
   */
  async setScene(scene: Scene3dManifest | string | null | undefined): Promise<void> {
    if (typeof scene === "string") {
      const response = await fetch(new URL(scene, document.baseURI).href);
      if (!response.ok) throw new Error(`Scene ${scene}: HTTP ${response.status}`);
      scene = (await response.json()) as Scene3dManifest;
    }
    // The same scene again (e.g. after every style update of an editor) keeps the layers.
    if (scene !== undefined && this.override !== undefined && sceneKeyOf(scene) === sceneKeyOf(this.override)) return;
    this.override = scene;
    this.refresh();
  }

  /** The scene shown now, or null; a scene with the entry names before 0.8.0 as read with the new ones. */
  getScene(): Scene3dManifest | null {
    return this.linesOnly ? null : this.scene;
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.showState();
    this.refresh();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /** The maplibre-3d-layers layers on the map (`Fill3DLayer`, `GltfLayer`s), e.g. to drive them frame by frame. */
  getLayers(): CustomLayerInterface[] {
    return [...this.custom];
  }

  /**
   * Resolves once everything the control draws for the map as it is now is on it: buildings and models, bridges, tunnels,
   * lifts, and the names and shields on them. They are built a while after the map has moved or loaded a tile; whoever
   * takes a picture or records the map frame by frame waits for this and then lets the map render once more.
   */
  async whenIdle(): Promise<void> {
    for (let before = -1; ;) {
      await this.until(() => this.hasTiles());
      const layers = this.terrainLayers.map(({ layer }) => layer);
      const builds = () => layers.reduce((sum, layer) => sum + layer.builds, 0);
      for (const layer of layers) layer.update();
      await this.until(() => {
        // Nobody else waits for the pause between two builds.
        for (const layer of layers) if (layer.isDue) layer.update();
        return layers.every((layer) => layer.isIdle) && (!this.remote || this.remote.isIdle);
      });
      await this.until(() => this.hasSymbols());
      await Promise.all(this.custom.map((layer) => (layer as { whenIdle?: () => Promise<void> }).whenIdle?.()));
      if (!this.map) return;
      // What came in the meantime may ask for more.
      const now = builds();
      if (now === before && this.hasTiles() && this.hasSymbols()) return;
      before = now;
    }
  }

  private async until(isDone: () => boolean) {
    while (this.map && !isDone()) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }

  /** Whether the tiles that the layers on the terrain are built from have loaded. */
  private hasTiles() {
    const map = this.map!;
    const terrain = map.getTerrain()?.source;
    const sources = new Set([...this.terrainLayers.map(({ source }) => source), ...(terrain ? [terrain] : [])]);
    return [...sources].every((id) => !map.getSource(id) || map.isSourceLoaded(id));
  }

  /** Whether the names, and what the ground keeps of its lines, are on the map as the last builds left them. */
  private hasSymbols() {
    const map = this.map!;
    return (
      [this.groundLines, this.groundNames, this.lineLabels].every((part) => part?.isIdle !== false) &&
      (!map.getSource(this.labelSourceId()) || map.isSourceLoaded(this.labelSourceId()))
    );
  }

  /** The 3D library, once loaded. */
  getLibrary(): Scene3dLibrary | undefined {
    return this.lib;
  }

  /** Load the 3D library now instead of waiting for `minzoom`. */
  loadLibrary(): Promise<Scene3dLibrary> {
    this.libPromise ??= this.options.library().then(
      (lib) => (this.lib = lib),
      (err) => {
        this.libPromise = undefined;
        throw err;
      },
    );
    return this.libPromise;
  }

  // ---------------------------------------------------------------- map events

  private onStyleLoad = () => {
    if (!this.map) return;
    this.pitch = null; // a new style, or a diffed one, starts with its own global state
    // MapLibre 6 fires style.load after a diffed setStyle too; the Style object stays the same then.
    if (styleOf(this.map) === this.loadedStyle) {
      this.syncWithStyle();
      return;
    }
    this.loadedStyle = styleOf(this.map);
    this.teardown(false); // whatever of the old scene a style diff left behind
    this.refresh();
  };

  private onStyleData = () => {
    this.areaColor?.changed();
    this.styleCount++;
    for (const name of this.styleLines.keys()) this.staleLines.add(name);
    this.syncWithStyle();
    this.syncAppLines();
  };

  /** The roads' source tells only now which layers it has, before its first tile. */
  private onSourceData = (e: MapSourceDataEvent) => {
    if (e.sourceDataType === "metadata" && this.scene && this.styleReady() && e.sourceId === bridgesOf(this.scene).source) this.keepDecks(this.scene, true);
  };

  // A diffed setStyle (setStyle without { diff: false }) keeps the Style object. It drops our source
  // and native layers as "not in the new style" but keeps the custom layers (MapLibre never serializes
  // them), and it may bring another scene or none. Same scene: put the source and native layers back
  // and keep the 3D layers. Another scene: rebuild.
  private syncWithStyle() {
    if (this.building || !this.map || !this.styleReady()) return;
    const map = this.map;
    const next = this.currentScene();
    if (next !== this.sceneRef) {
      if (sceneKeyOf(next) !== this.sceneKey) {
        this.refresh();
        return;
      }
      this.sceneRef = next; // the same scene in a new object
    }
    if (!this.scene) return;
    const own = [...this.custom, ...this.terrainLayers.map(({ layer }) => layer), ...(this.appLines ? [this.appLines] : [])];
    if (own.some(({ id }) => !map.getLayer(id))) this.refresh();
    else if (
      this.native.some((id) => !map.getLayer(id)) ||
      [...this.copies, ...this.labelLayers].some((id) => !map.getLayer(id)) ||
      this.groundLines?.intact === false ||
      this.groundNames?.intact === false ||
      this.lineLabels?.intact === false ||
      (usesBuildingsSource(this.scene) && !map.getSource(this.sourceId()))
    )
      this.restoreNative();
    else {
      // The style put the filters of its lines back.
      const line = this.replacedLines.find(({ id }) => map.getLayer(id));
      if (line && !this.leavesOut(line.id, line.without)) {
        for (const { id } of this.replacedLines) this.adjusted.delete(`filter|${id}|`);
        this.leaveOutLines();
      }
      this.syncPitch();
    }
  }

  private onZoom = () => {
    if (!this.map || this.lib || !this.scene || !usesLibrary(this.scene) || this.map.getZoom() < this.options.minzoom) return;
    this.loadCustom(this.scene, this.generation);
  };

  /** Whether the others leave the ground depends on the terrain: the style keeps their lines, see Takeover. */
  private tunnelFilter(scene: Scene3dManifest) {
    const { kinds, tileZoom } = tunnelsOf(scene);
    return tunnelFilter(
      kinds.filter((k) => !isCoveredKind(k)),
      tileZoom,
    );
  }

  /** `["global-state", "pitch"]` for the scene's opacity fades. Whole degrees: each change is a style update. */
  private syncPitch = () => {
    if (!this.map || this.linesOnly || !this.styleReady()) return;
    const pitch = Math.round(this.map.getPitch());
    if (pitch === this.pitch) return;
    this.pitch = pitch;
    this.map.setGlobalStateProperty("pitch", pitch);
  };

  // ---------------------------------------------------------------- building

  private styleReady(): boolean {
    return !!this.map && !!this.loadedStyle && styleOf(this.map) === this.loadedStyle;
  }

  private currentScene(): Scene3dManifest | null {
    if (!this.enabled) return null;
    if (this.override !== undefined) return this.override;
    // Straight from the stylesheet MapLibre keeps: this runs on every styledata (every whole degree of
    // tilt, see syncPitch), and getStyle() clones every layer. getStyle() only as a fallback.
    const sheet = (this.map as unknown as { style?: { stylesheet?: { metadata?: unknown } } } | undefined)?.style?.stylesheet;
    const metadata = (sheet ? sheet.metadata : this.map?.getStyle()?.metadata) as Record<string, unknown> | undefined;
    return (metadata?.[SCENE3D_METADATA_KEY] as Scene3dManifest | undefined) ?? null;
  }

  private refresh() {
    const map = this.map;
    if (!map || !this.styleReady()) return;
    this.building = true;
    try {
      this.teardown(true);
      const generation = ++this.generation;
      let scene = this.currentScene();
      this.sceneRef = scene;
      this.sceneKey = sceneKeyOf(scene);
      if (scene && scene.version !== 1) {
        this.warnOnce(`version-${String(scene.version)}`, `Scene3dControl: unsupported scene version ${String(scene.version)}`);
        scene = null;
      }
      if (scene) scene = withCurrentNames(scene);
      // Without a scene the control stays silent about it: getScene() and the event say null.
      this.linesOnly = !scene;
      if (this.enabled && this.options.linesOverTerrain && this.override !== null && isFlat(scene) && map.getSource(ROADS_SOURCE))
        scene = { version: 1, source: "", ...scene, ...LINES_ONLY };
      this.scene = scene;
      if (scene) {
        this.syncPitch();
        if (adjustsStyleLayers(scene)) this.adjustOnceBuildingsLoad(generation);
        this.addNative(scene);
        this.addTerrainLayers(scene);
        this.addAppLines();
        if (this.lib) this.addCustom(scene, generation);
        else if (usesLibrary(scene) && map.getZoom() >= this.options.minzoom) this.loadCustom(scene, generation);
      }
    } finally {
      this.building = false;
    }
    this.fire("scene.change", { scene: this.getScene() });
  }

  private sourceId() {
    return `${this.options.idPrefix}buildings`;
  }

  /** The id of the style's first symbol layer: the scene goes right below it. */
  private labelsAnchor(): string | undefined {
    return this.map?.getStyle().layers.find((l) => l.type === "symbol" && !l.id.startsWith(this.options.idPrefix))?.id;
  }

  /** The layer a scene layer goes below for `position`: none for "top", the style layer it names, else `anchor`. */
  private beforeFor(position: Scene3dPosition | undefined, anchor: string | undefined) {
    if (position === "top") return undefined;
    if (!position || position === "below-labels") return anchor;
    if (!position.startsWith(this.options.idPrefix) && this.map?.getLayer(position)) return position;
    this.warnOnce(`position-${position}`, `Scene3dControl: the style has no layer "${position}", the scene goes under the labels`);
    return anchor;
  }

  /**
   * The buildings source and the native layers, each below the layer its position names. `place` can pick another
   * layer for a position (restoreNative: the 3D layers with the same position).
   */
  private addNative(scene: Scene3dManifest, place = (_position: Scene3dPosition, before: string | undefined) => before) {
    const map = this.map!;
    const source = this.sourceId();
    if (!usesBuildingsSource(scene)) return; // trees only: no buildings source to load (or to answer 403 without a key)
    if (!map.getSource(source)) map.addSource(source, { type: "vector", url: this.withKey(scene.source) });
    const p = this.options.idPrefix;
    const anchor = this.labelsAnchor();
    const before = (position: Scene3dPosition | undefined) => place(position ?? "below-labels", this.beforeFor(position, anchor));
    if (scene.building_extruded) {
      const { position } = scene.building_extruded;
      const extruded = layerOptions(scene.building_extruded);
      map.addLayer({ id: `${p}building_extruded`, type: "fill-extrusion", source, "source-layer": "buildings2d", ...extruded } as never, before(position));
      this.native.push(`${p}building_extruded`);
    } else {
      // The Fill3DLayers (buildings, landmarks) read tiles MapLibre only loads for a source a style layer uses.
      map.addLayer(
        { id: `${p}consumer`, type: "fill", source, "source-layer": "buildings2d", filter: ["boolean", false], paint: { "fill-opacity": 0 } },
        before((scene.building_3d ?? scene.landmarks_3d)?.position),
      );
      this.native.push(`${p}consumer`);
    }
    this.keepDecks(scene);
  }

  /** After a diffed setStyle with the same scene: put back the source and native layers, keep the 3D layers. */
  private restoreNative() {
    const map = this.map!;
    const scene = this.scene!;
    this.building = true;
    try {
      for (const id of [...this.native, ...this.copies]) if (map.getLayer(id)) map.removeLayer(id);
      this.native = [];
      this.copies = [];
      this.removeDeckLabels();
      this.groundLines?.remove();
      this.groundNames?.remove();
      this.lineLabels?.remove();
      // The new style brought its own values for the layers we adjust (the diff put them back); remember those.
      this.adjusted.clear();
      // Under the 3D layers with the same position again, as in a full build.
      this.addNative(scene, (position, before) => this.custom.find((l) => this.customPosition.get(l.id) === position)?.id ?? before);
      if (adjustsStyleLayers(scene)) {
        if (this.sourceOk) this.adjustStyleLayers();
        else {
          this.stopWaiting?.();
          this.adjustOnceBuildingsLoad(this.generation);
        }
      }
      if (map.getTerrain()) this.leaveOutLines();
      else if (this.hasLandmarkRoads()) this.groundLines?.apply();
      this.pitch = null;
      this.syncPitch();
    } finally {
      this.building = false;
    }
  }

  private loadCustom(scene: Scene3dManifest, generation: number) {
    this.loadLibrary().then(
      () => {
        if (generation === this.generation && this.scene === scene && !this.custom.length) this.addCustom(scene, generation);
      },
      (err) => console.error("Scene3dControl: could not load @maptoolkit/maplibre-3d-layers", err),
    );
  }

  private addCustom(scene: Scene3dManifest, generation: number) {
    const map = this.map;
    const lib = this.lib;
    if (!map || !lib || generation !== this.generation || !this.styleReady()) return;
    const anchor = this.labelsAnchor();
    const p = this.options.idPrefix;
    const add = (layer: CustomLayerInterface, position: Scene3dPosition | undefined) => {
      map.addLayer(layer, this.beforeFor(position, anchor));
      this.custom.push(layer);
      this.customPosition.set(layer.id, position ?? "below-labels");
    };
    this.building = true;
    try {
      // The landmarks have a layer of their own, so the buildings' layer leaves them out. A scene without
      // `landmarks_3d` keeps them in `building_3d`: drawn as plain buildings rather than missing.
      const landmarksFilter = scene.landmarks_3d ? (scene.landmarks_3d.filter ?? LANDMARKS_FILTER) : undefined;
      if (scene.building_3d) {
        const { position } = scene.building_3d;
        const buildings = layerOptions(scene.building_3d);
        const filter = landmarksFilter && ["all", ...(buildings.filter ? [buildings.filter] : []), ["!", landmarksFilter]];
        add(
          new lib.Fill3DLayer({ id: `${p}building_3d`, source: this.sourceId(), "source-layer": "buildings3d", ...buildings, ...(filter ? { filter } : {}) }),
          position,
        );
      }
      if (scene.landmarks_3d) {
        const { position } = scene.landmarks_3d;
        const landmarks = layerOptions(scene.landmarks_3d);
        add(
          new lib.Fill3DLayer({ id: `${p}landmarks_3d`, source: this.sourceId(), "source-layer": "buildings3d", ...landmarks, filter: landmarksFilter }),
          position,
        );
      }
      const library = scene.models ?? {};
      for (const entry of scene.gltf ?? []) {
        const { id, position, models: ids, ...options } = entry;
        if (!map.getSource(options.source)) {
          this.warnOnce(`source-${options.source}`, `Scene3dControl: the style has no source "${options.source}", layer "${id}" left out`);
          continue;
        }
        const picked = ids ?? Object.keys(library);
        const models = Object.fromEntries(picked.filter((m) => library[m]).map((m) => [m, this.modelUrl(library[m])]));
        if (!Object.keys(models).length) continue;
        add(new lib.GltfLayer({ id: `${p}${id}`, models, ...options }), position);
      }
      this.addLandmarkRoads(scene);
    } finally {
      this.building = false;
    }
  }

  private removeCustom() {
    const map = this.map;
    if (map) for (const layer of this.custom) this.removeLayer(layer);
    this.custom = [];
    this.customPosition.clear();
  }

  private removeLayer(layer: CustomLayerInterface) {
    const map = this.map!;
    if (map.getLayer(layer.id)) map.removeLayer(layer.id);
    // A replaced style never calls onRemove; without it the layer keeps listening to the map.
    else layer.onRemove?.(map, undefined as unknown as WebGL2RenderingContext);
  }

  // ---------------------------------------------------------------- bridges and lifts

  private addTerrainLayers(scene: Scene3dManifest) {
    const { bridges_3d, lifts_3d, tunnels_3d } = scene;
    const prefix = this.options.idPrefix;
    // The same for bridges and tunnels, unless they come from different roads: the ground is that of the bridges then.
    const roads = bridges_3d || !tunnels_3d ? (bridges_3d || drawsLandmarks(scene) ? bridgesOf(scene) : undefined) : tunnelsOf(scene);
    if (this.options.worker && typeof Worker !== "undefined")
      this.remote ??= new RemoteBuilds(this.map!, () => new BuildWorker({ name: "scene3d" }), {
        onGround: (cut) => this.groundLines?.set(cut),
        onLabels: this.onDeckLabels,
        onNames: this.onNames,
      });
    const takeover = (this.takeover = roads && new Takeover((cut) => this.groundLines?.set(cut)));
    if (roads)
      this.groundLines = new GroundLines(
        this.map!,
        prefix,
        roads.source,
        roads.sourceLayer,
        () => [...this.lineLayersOf(roads), ...this.symbolLayersOf(roads)],
        this.layersOf(roads, true),
      );
    this.addNames(scene);
    const takeoverOf = ({ source, sourceLayer }: { source: string; sourceLayer: string }) =>
      source === roads?.source && sourceLayer === roads.sourceLayer ? takeover : undefined;
    if (tunnels_3d) {
      const options = tunnelsOf(scene);
      const { opacity, colors } = tunnels_3d;
      // Below everything that stands on the ground, or the lines would shine through houses and trees as well.
      const position = tunnels_3d.position ?? (scene.gltf?.[0]?.position || scene.building_3d?.position || scene.building_extruded?.position);
      this.addTerrainLayer(position, options, "tunnels", this.tunnelFilter(scene), () => {
        const layer: TunnelLayer = new TunnelLayer(
          this.remoteFor("tunnels", {
            loadFar: (wants: FarWant[], give: (gift: FarGift) => void = (gift) => layer.give(gift)) => {
              for (const want of wants) void loadFar(this.map!, want).then(give);
            },
            onFar: () => layer.update(),
            id: `${prefix}tunnels_3d`,
            ...options,
            lines: this.linesOf(options),
            takeover: takeoverOf(options),
            names: this.namesFor(options),
            models: tunnels_3d.models,
            opacity,
            colors,
          }),
        );
        return layer;
      });
    }
    if (bridges_3d) {
      const options = bridgesOf(scene);
      this.addTerrainLayer(bridges_3d.position, options, "bridges", bridgeFilter(options.kinds, options.tileZoom), () => {
        return new BridgeLayer(
          this.remoteFor("bridges", {
            id: `${prefix}bridges_3d`,
            ...options,
            ...this.labelOptions(scene),
            landmarks: this.landmarkOptions(scene),
            takeover: takeoverOf(options),
            names: this.namesFor(options),
            lines: this.linesOf(options),
            models: bridges_3d.models,
            colors: bridges_3d.colors,
            areaColor: (this.areaColor = new BridgeAreaColor(this.map!)),
          }),
        );
      });
    }
    if (lifts_3d) {
      const options = liftsOf(scene);
      this.addTerrainLayer(lifts_3d.position, options, "lifts", liftFilter(options.kinds), () => {
        return new LiftLayer(
          this.remoteFor("lifts", {
            id: `${prefix}lifts_3d`,
            ...options,
            lines: this.linesOf(options),
            names: this.namesFor(options),
            models: lifts_3d.models,
            colors: lifts_3d.colors,
          }),
        );
      });
    }
    this.leaveOutLines();
  }

  /** The options of a layer that has its mesh built by the worker, if there is one. */
  private remoteFor<T extends { id: string; takeover?: Takeover; onLabels?: unknown; landmarks?: LandmarkOptions; names?: Names }>(
    kind: BuildKind,
    options: T & Pick<RemoteLayer, "loadFar" | "onFar">,
  ): T & { remote?: Remote } {
    const { remote } = this;
    if (!remote) return options;
    const { id, takeover, onLabels, landmarks, names } = options;
    remote.add(id, {
      message: { kind, options: plain(options), takeover: !!takeover, labels: !!onLabels, names: names?.labelLayer, landmarks: landmarks?.source },
      shown: landmarks?.shown,
      decks: landmarks?.decks,
      loadFar: options.loadFar,
      onFar: options.onFar,
    });
    return { ...options, remote };
  }

  private onNames = ({ cut, labels }: { cut?: GroundCut; labels?: DeckLabels }) => {
    if (!this.map || !this.styleReady()) return;
    const building = this.building;
    this.building = true; // copies of layers fire styledata
    try {
      if (labels) this.lineLabels?.set(labels);
      if (cut) this.groundNames?.set(cut);
    } finally {
      this.building = building;
    }
  };

  /** Where the names of the roads are, for the layers that draw them off the ground. */
  private nameSource?: { source: string; sourceLayer: string; labelLayer: string };

  private addNames(scene: Scene3dManifest) {
    const map = this.map!;
    this.nameSource = undefined;
    if (!hasSymbolHeight() || !canLiftSymbols(map)) return;
    const { source, sourceLayer } = scene.tunnels_3d ? tunnelsOf(scene) : scene.bridges_3d ? bridgesOf(scene) : liftsOf(scene);
    if (!(scene.tunnels_3d || scene.bridges_3d || scene.lifts_3d) || !map.getSource(source)) return;
    const labelLayer = scene.bridges_3d?.["label-layer"] ?? "road_label";
    this.nameSource = { source, sourceLayer, labelLayer };
    const names = { source, sourceLayer: labelLayer };
    const both = [names, { source, sourceLayer }];
    const prefix = this.options.idPrefix;
    this.names = new Names(labelLayer, this.onNames);
    const zoomed = () =>
      this.symbolLayersOf(names).map((layer) => ({ ...layer, filter: ["all", ...(layer.filter ? [layer.filter] : []), NAME_ZOOMS] as FilterSpecification }));
    this.groundNames = new GroundLines(map, prefix, source, labelLayer, zoomed, this.layersOf(names), "ground_names");
    const layersOf = both.map((of) => this.layersOf(of));
    this.lineLabels = new LineLabels(
      map,
      prefix,
      () => both.flatMap((of) => this.symbolLayersOf(of)),
      (look) => layersOf.flatMap((layers) => layers(look)),
      ({ layout }) => spacingZooms(layout?.["symbol-spacing"]),
    );
  }

  private namesFor({ source, sourceLayer }: { source: string; sourceLayer: string }) {
    return source === this.nameSource?.source && sourceLayer === this.nameSource.sourceLayer ? this.names : undefined;
  }

  /** The style's layers with symbols along the lines of a source layer, as they are without us. */
  private symbolLayersOf({ source, sourceLayer }: { source: string; sourceLayer: string }): SymbolLayerSpecification[] {
    const own = (id: string, property: string, value: unknown) =>
      this.groundNames?.ownOpacity(id, this.groundLines ? this.groundLines.ownOpacity(id, value, property) : value, property) ?? value;
    return this.map!.getStyle().layers.flatMap((layer): SymbolLayerSpecification[] => {
      if (layer.type !== "symbol" || layer.source !== source || layer["source-layer"] !== sourceLayer || layer.id.startsWith(this.options.idPrefix)) return [];
      if (["point", undefined].includes(layer.layout?.["symbol-placement"] as string | undefined) || layer.layout?.visibility === "none") return [];
      const adjusted = this.adjusted.get(`filter|${layer.id}|`);
      const filter = (adjusted ? adjusted.value : layer.filter) as FilterSpecification | undefined;
      if (isLegacyFilter(filter)) return [];
      const paint: Record<string, unknown> = { ...layer.paint };
      for (const property of ["text-opacity", "icon-opacity"]) {
        if (!(property in paint)) continue;
        paint[property] = own(layer.id, property, paint[property]);
        if (paint[property] === undefined) delete paint[property];
      }
      const asStyled = { ...layer, filter, paint } as SymbolLayerSpecification;
      if (!filter) delete asStyled.filter;
      return [asStyled];
    });
  }

  /** Which of the style's layers along a source layer draw a feature: those with symbols, and with `lines` those of lines as well. */
  private layersOf(of: { source: string; sourceLayer: string }, lines = false): (look: { properties: Record<string, unknown>; tileZoom: number }) => string[] {
    const lineLayers = lines ? this.linesOf(of) : undefined;
    let known: { key: string; layers: StyleLines } | undefined;
    let sheet: unknown;
    return (look) => {
      // Asked for many features in a row, and the style changes in between only with its layers' order or filters.
      const now = this.styleCount;
      if (sheet !== now) {
        sheet = now;
        // Only their filters matter.
        const filters = this.symbolLayersOf(of).map(({ id, filter }) => ({ id, type: "line", source: of.source, ...(filter && { filter }) }));
        const key = JSON.stringify(filters);
        if (key !== known?.key) known = { key, layers: new StyleLines(filters as LineLayerSpecification[], this.map!.getGlobalState?.() ?? {}) };
      }
      return [...(lineLayers?.().layersOf(look) ?? []), ...known!.layers.layersOf(look)];
    };
  }

  private labelOptions(scene: Scene3dManifest) {
    return hasSymbolHeight() ? { labelLayer: scene.bridges_3d?.["label-layer"] ?? "road_label", onLabels: this.onDeckLabels } : {};
  }

  /** The landmarks are on the map once their source has loaded and there is a layer that draws them. */
  private landmarkOptions(scene: Scene3dManifest) {
    if (!drawsLandmarks(scene)) return undefined;
    const source = this.sourceId();
    return {
      source,
      shown: () => this.custom.length > 0 && !!(this.map?.getSource(source) as { vectorLayerIds?: string[] } | undefined)?.vectorLayerIds,
      decks: () => this.decksSource ?? bridgesOf(scene).source,
    };
  }

  /**
   * MapLibre drops what no style layer reads from the tiles it cuts for zooms past those of the source: a layer that
   * reads the decks and draws nothing. Not for tiles without decks, where it would be an error. MapLibre also remembers
   * the tiles it has cut, so unless this is `early`, before the first tile, the decks come from a second source of the
   * same tiles.
   */
  private keepDecks(scene: Scene3dManifest, early = false) {
    const map = this.map!;
    const { source } = bridgesOf(scene);
    const id = `${this.options.idPrefix}${DECK_LAYER}`;
    if (
      !drawsLandmarks(scene) ||
      map.getLayer(id) ||
      !(map.getSource(source) as { vectorLayerIds?: string[] } | undefined)?.vectorLayerIds?.includes(DECK_LAYER)
    )
      return;
    this.decksSource = early ? source : id;
    if (!early && !map.getSource(id)) map.addSource(id, map.getStyle().sources[source]);
    map.addLayer(
      { id, type: "line", source: this.decksSource, "source-layer": DECK_LAYER, minzoom: MODEL_ZOOM - 1, filter: ["boolean", false] },
      this.labelsAnchor(),
    );
    this.native.push(id);
  }

  /** The style's roads on the decks of the landmarks. After the models, or these would cover them. */
  private addLandmarkRoads(scene: Scene3dManifest) {
    const landmarks = this.landmarkOptions(scene);
    const options = bridgesOf(scene);
    const { source, sourceLayer } = options;
    const map = this.map!;
    if (!landmarks || !map.getSource(source)) return;
    const bridges = this.terrainLayers.some(({ layer }) => layer instanceof BridgeLayer);
    const layer = new LandmarkLayer(
      this.remoteFor("landmarks", {
        id: `${this.options.idPrefix}landmark_roads`,
        ...options,
        ...(bridges ? {} : this.labelOptions(scene)),
        landmarks,
        bridges,
        takeover: this.takeover && this.groundLines?.reads(source, sourceLayer) ? this.takeover : undefined,
        lines: this.linesOf(options),
      }),
    );
    this.terrainLayers.push({ layer, source, sourceLayer, filter: ON_LANDMARK });
    map.addLayer(layer, this.beforeFor((scene.landmarks_3d ?? scene.building_3d)?.position, this.labelsAnchor()));
    this.leaveOutLines();
    this.addAppLines();
  }

  /** The app's lines on the decks and in the tunnels, once it has marked any. After all that draws decks: their surface would cover them. */
  private addAppLines() {
    const map = this.map!;
    if (!hasAppLines(map)) return;
    const tunnels = this.terrainLayers.flatMap(({ layer }) => (layer instanceof TunnelLayer ? [layer] : []));
    const layers = [...this.terrainLayers.flatMap(({ layer }) => (layer instanceof BridgeLayer || layer instanceof LandmarkLayer ? [layer] : [])), ...tunnels];
    if (!layers.length) return;
    const decks = () => layers.flatMap((layer) => layer.decks());
    const ways = () => layers[0].groundLines();
    if (this.appLines) this.removeAppLines();
    const lines = (this.appLines = new AppLines({ prefix: this.options.idPrefix, decks, ways, symbols: hasSymbolHeight(), isLegacyFilter }));
    for (const layer of layers) layer.watchDecks(() => lines.renew());
    for (const layer of tunnels) layer.drawBuried = (args) => lines.drawBuried(args);
    const order = map.getLayersOrder();
    map.addLayer(lines, order[Math.max(...layers.map(({ id }) => order.indexOf(id))) + 1]);
  }

  private removeAppLines() {
    if (!this.appLines) return;
    if (this.styleReady()) this.appLines.restoreAll();
    this.removeLayer(this.appLines);
    this.appLines = undefined;
  }

  private syncAppLines() {
    if (this.building || !this.styleReady()) return;
    this.building = true; // copies of layers fire styledata
    try {
      if (this.appLines) this.appLines.sync();
      else this.addAppLines();
    } finally {
      this.building = false;
    }
  }

  private addTerrainLayer(
    position: Scene3dPosition | undefined,
    { kinds, source, sourceLayer }: { kinds: string[]; source: string; sourceLayer: string },
    what: string,
    filter: FilterSpecification,
    create: () => BridgeLayer | LiftLayer | TunnelLayer,
  ) {
    const map = this.map!;
    if (!kinds.length) return;
    if (!map.getSource(source)) {
      this.warnOnce(`source-${source}-${what}`, `Scene3dControl: the style has no source "${source}", ${what} left out`);
      return;
    }
    const layer = create();
    this.terrainLayers.push({ layer, source, sourceLayer, filter });
    map.addLayer(layer, this.beforeFor(position, this.labelsAnchor()));
  }

  /** The 3D bridges and lifts replace the style's lines only over terrain: without it nothing is spanned. */
  private onTerrain = () => {
    if (!this.map || !this.styleReady()) return;
    if (this.map.getTerrain()) this.leaveOutLines();
    else this.showLines();
    this.appLines?.onTerrain();
  };

  /** The style's line layers of a source layer, with the filters they have without us. */
  private linesOf({ source, sourceLayer }: { source: string; sourceLayer: string }): () => StyleLines {
    const name = `${source}|${sourceLayer}`;
    return () => {
      const known = this.styleLines.get(name);
      if (known && !this.staleLines.has(name)) return known.lines;
      const map = this.map!;
      const layers = this.lineLayersOf({ source, sourceLayer });
      const key = JSON.stringify(layers);
      const lines = known?.key === key ? known.lines : new StyleLines(layers, map.getGlobalState?.() ?? {});
      this.styleLines.set(name, { key, lines });
      this.staleLines.delete(name);
      return lines;
    };
  }

  private lineLayersOf({ source, sourceLayer }: { source: string; sourceLayer: string }): LineLayerSpecification[] {
    return this.map!.getStyle().layers.flatMap((layer) => {
      if (layer.type !== "line" || layer.source !== source || layer["source-layer"] !== sourceLayer || layer.id.startsWith(this.options.idPrefix)) return [];
      const adjusted = this.adjusted.get(`filter|${layer.id}|`);
      const filter = (adjusted ? adjusted.value : layer.filter) as FilterSpecification | undefined;
      if (isLegacyFilter(filter)) return [];
      const own = { ...layer, filter } as LineLayerSpecification;
      const opacity = layer.paint?.["line-opacity"];
      const without = this.groundLines ? this.groundLines.ownOpacity(layer.id, opacity) : opacity;
      if (without === opacity) return [own];
      const paint = { ...layer.paint, "line-opacity": without };
      if (without === undefined) delete paint["line-opacity"];
      return [{ ...own, paint: paint as LineLayerSpecification["paint"] }];
    });
  }

  /** What the filter of a line layer gets on top while bridges and lifts are 3D; undefined for one that has none of them. */
  private notIn3D(layer: SourceLayerSpecification): unknown[] | undefined {
    const { type, source, "source-layer": sourceLayer } = layer;
    if (type === "fill") {
      // The outline of a bridge from above: without the road on it, a pale strip at the bottom of the valley.
      const bridges = this.terrainLayers.some((l) => l.source === source && l.sourceLayer === sourceLayer && l.layer instanceof BridgeLayer);
      if (!bridges || !JSON.stringify(layer.filter ?? null).includes('"bridge"')) return undefined;
      return ["!", bridgeAreaFilter(bridgesOf(this.scene!).tileZoom)];
    }
    const filters = this.terrainLayers
      .filter(
        (l) =>
          l.source === source &&
          l.sourceLayer === sourceLayer &&
          // The lines of the roads on landmarks go once these are on the map, see Takeover.
          (type === "line"
            ? !(l.layer instanceof LandmarkLayer)
            : l.layer instanceof TunnelLayer ||
              ((l.layer instanceof BridgeLayer || (l.layer instanceof LandmarkLayer && this.landmarkLabels)) && hasSymbolHeight())),
      )
      .map((l) => l.filter);
    return filters.length ? ["!", filters.length > 1 ? ["any", ...filters] : filters[0]] : undefined;
  }

  private leavesOut(id: string, without: unknown[]): boolean {
    const filter = this.map!.getFilter(id) as unknown[] | undefined;
    return filter?.[0] === "all" && JSON.stringify(filter[filter.length - 1]) === JSON.stringify(without);
  }

  /** Take what is drawn in 3D out of the style's line layers of the same source layer. */
  private leaveOutLines() {
    const map = this.map!;
    if (!this.terrainLayers.length || !map.getTerrain()) return;
    const building = this.building;
    this.building = true; // a new filter fires styledata
    try {
      this.replacedLines = [];
      // To check a filter MapLibre writes out the whole style: once for what is added, the layer's own is in the style already.
      const checked = new Set<string>();
      for (const layer of map.getStyle().layers) {
        if (!["line", "symbol", "fill"].includes(layer.type) || layer.id.startsWith(this.options.idPrefix)) continue;
        const without = this.notIn3D(layer as SourceLayerSpecification);
        if (!without) continue;
        const { id } = layer;
        if (!this.leavesOut(id, without)) {
          const filter = map.getFilter(id) as FilterSpecification | undefined;
          if (isLegacyFilter(filter)) {
            this.warnOnce(`filter-${id}`, `Scene3dControl: style layer "${id}" has no expression filter and keeps its bridges and lifts on the ground`);
            continue;
          }
          const key = `filter|${id}|`;
          if (!this.adjusted.has(key)) this.adjusted.set(key, { id, kind: "filter", property: "", value: filter });
          const added = JSON.stringify(without);
          map.setFilter(id, ["all", ...(filter ? [filter] : []), without] as unknown as FilterSpecification, { validate: !checked.has(added) });
          if (this.leavesOut(id, without)) checked.add(added);
        }
        this.replacedLines.push({ id, without });
      }
      this.addDeckLabels();
      this.groundLines?.apply();
      this.groundNames?.apply();
      this.lineLabels?.apply();
    } finally {
      this.building = building;
    }
  }

  private showLines() {
    const map = this.map!;
    const building = this.building;
    this.building = true;
    try {
      for (const { id, without } of this.replacedLines) {
        if (!map.getLayer(id) || !this.leavesOut(id, without)) continue;
        const [, own, rest] = map.getFilter(id) as unknown as [string, FilterSpecification, unknown];
        map.setFilter(id, rest ? own : null);
      }
      this.replacedLines = [];
      this.removeDeckLabels();
      this.groundNames?.remove();
      this.lineLabels?.remove();
      // The roads on landmarks stay up there.
      if (!this.hasLandmarkRoads()) this.groundLines?.remove();
    } finally {
      this.building = building;
    }
  }

  private hasLandmarkRoads() {
    return this.terrainLayers.some(({ layer }) => layer instanceof LandmarkLayer);
  }

  private labelSourceId() {
    return `${this.options.idPrefix}deck_labels`;
  }

  private onDeckLabels = (labels: DeckLabels) => {
    if (!labels.features.length && !this.deckLabels.features.length) return;
    this.deckLabels = labels;
    // Only now is there a landmark with a road: a new filter makes MapLibre parse the roads again.
    if (labels.features.length && !this.landmarkLabels && this.hasLandmarkRoads()) {
      this.landmarkLabels = true;
      this.leaveOutLines();
    }
    if (this.map && this.styleReady()) (this.map.getSource(this.labelSourceId()) as GeoJSONSource | undefined)?.setData(labels as never);
  };

  /**
   * A copy of each of the style's symbol layers along roads for the decks, at their height. All of them above the
   * topmost of these layers, and between the two the blockers: MapLibre places from the top, so the symbols of the style
   * keep off the decks and the ground below, where the name of the bridge's own road would show a second time.
   */
  private addDeckLabels() {
    const map = this.map!;
    const bridges = this.terrainLayers.find(({ layer }) => layer instanceof BridgeLayer || layer instanceof LandmarkLayer);
    if (!bridges || (bridges.layer instanceof LandmarkLayer && !this.landmarkLabels) || !hasSymbolHeight() || this.labelLayers.length) return;
    const labelLayer = this.scene?.bridges_3d?.["label-layer"] ?? "road_label";
    const { layers } = map.getStyle();
    const along = layers.filter(
      (l): l is SymbolLayerSpecification =>
        l.type === "symbol" &&
        l.source === bridges.source &&
        [bridges.sourceLayer, labelLayer].includes(l["source-layer"] ?? "") &&
        !["point", undefined].includes(l.layout?.["symbol-placement"] as string | undefined) &&
        !isLegacyFilter(l.filter),
    );
    if (!along.length) return;
    const source = this.labelSourceId();
    const p = this.options.idPrefix;
    // Whole lines in every tile: MapLibre puts a symbol into the middle of what the tile has of a line.
    if (!map.getSource(source)) map.addSource(source, { type: "geojson", data: this.deckLabels as never, maxzoom: 14, buffer: 512, tolerance: 0 });
    const blank = `${p}blank`;
    if (!map.hasImage(blank)) map.addImage(blank, { width: 20, height: 20, data: new Uint8Array(20 * 20 * 4) });
    const before = layers[layers.indexOf(along[along.length - 1]) + 1]?.id;
    const height = { "symbol-height-anchor": "absolute", "symbol-height-offset": ["get", LABEL_HEIGHT] };
    // The one in the middle of a bridge shows at every zoom.
    const only = (what: string, later = 0) => [
      ["==", ["get", LABEL_SOURCE], what],
      ["any", ["==", ["get", LABEL_ZOOM], 0], [">=", ["zoom"], ["+", ["get", LABEL_ZOOM], later]]],
    ];
    const minzoom = farZoom(this.scene?.bridges_3d?.tile_zoom ?? 14);
    const add = (layer: { id: string } & Record<string, unknown>) => {
      map.addLayer(layer as unknown as LayerSpecification, before);
      this.labelLayers.push(layer.id);
    };
    add({
      id: `${p}bridges_3d:${BLOCKER}`,
      type: "symbol",
      source,
      minzoom,
      filter: ["all", ...only(BLOCKER)],
      layout: { ...height, "icon-image": blank, "icon-allow-overlap": true, "icon-padding": 0 },
    });
    for (const layer of along) {
      const { "source-layer": sourceLayer, ...rest } = layer;
      const adjusted = this.adjusted.get(`filter|${layer.id}|`);
      const own = (adjusted ? adjusted.value : layer.filter) as FilterSpecification | undefined;
      const { "symbol-spacing": spacing, ...ownLayout } = layer.layout ?? {};
      const layout: Record<string, unknown> = { ...ownLayout, ...height, "symbol-placement": "line-center" };
      const written = "text-field" in layout && layout["text-rotation-alignment"] !== "viewport";
      // Flat on the deck: text along a line that faces the viewer stays on the ground in MapLibre, whatever its height.
      if (written) layout["text-pitch-alignment"] = "map";
      const filter = ["all", ...(own ? [own] : []), ...only(sourceLayer!, spacingZooms(spacing)), ["==", ["get", LABEL_KIND], written ? "name" : "icon"]];
      add({ ...rest, id: `${p}bridges_3d:${layer.id}`, source, minzoom: Math.max(minzoom, layer.minzoom ?? 0), filter, layout });
    }
  }

  private removeDeckLabels() {
    const map = this.map!;
    for (const id of this.labelLayers) if (map.getLayer(id)) map.removeLayer(id);
    this.labelLayers = [];
    if (this.styleReady() && map.getSource(this.labelSourceId())) map.removeSource(this.labelSourceId());
  }

  /** Remove everything the control added; `restore` puts the style's own values of the adjusted layers back. */
  private teardown(restore: boolean) {
    const map = this.map;
    this.stopWaiting?.();
    this.building = true;
    try {
      this.removeCustom();
      if (map) {
        this.removeAppLines();
        for (const { layer } of this.terrainLayers) this.removeLayer(layer);
        this.remote?.clear();
        this.removeDeckLabels();
        if (this.styleReady()) {
          this.groundLines?.remove();
          this.groundNames?.remove();
          this.lineLabels?.remove();
        } else {
          this.groundLines?.stop();
          this.groundNames?.stop();
        }
        this.lineLabels?.stop();
        for (const id of [...this.native, ...this.copies]) if (map.getLayer(id)) map.removeLayer(id);
        for (const id of [this.sourceId(), `${this.options.idPrefix}${DECK_LAYER}`]) if (map.getSource(id) && this.styleReady()) map.removeSource(id);
        if (restore && this.styleReady()) {
          const props = styleProps(map);
          for (const { id, kind, property, value } of this.adjusted.values()) {
            if (!map.getLayer(id)) continue;
            if (kind === "layout") props.setLayoutProperty(id, property, value);
            else if (kind === "paint") props.setPaintProperty(id, property, value);
            else map.setFilter(id, (value ?? null) as FilterSpecification | null);
          }
        }
      }
      this.native = [];
      this.copies = [];
      this.adjusted.clear();
      this.terrainLayers = [];
      this.replacedLines = [];
      this.styleLines.clear();
      this.groundLines = this.takeover = this.groundNames = this.lineLabels = this.names = undefined;
      this.decksSource = undefined;
      this.deckLabels = NO_LABELS;
      this.landmarkLabels = false;
      this.scene = null;
      this.sourceOk = false;
    } finally {
      this.building = false;
    }
  }

  /**
   * Adjust the style layers the scene names (`style_layers`) only once its buildings source has loaded. Without a
   * working API key it answers 403, and the style stays as it is: its own 3D buildings, its labels.
   */
  private adjustOnceBuildingsLoad(generation: number) {
    const map = this.map!;
    const id = this.sourceId();
    const onData = (e: MapSourceDataEvent) => {
      // removeSource fires a metadata event too; the source is gone by then.
      if (e.sourceId !== id || e.sourceDataType !== "metadata" || !map.getSource(id)) return;
      this.stopWaiting?.();
      if (generation !== this.generation || !this.styleReady()) return;
      this.sourceOk = true;
      this.adjustStyleLayers();
    };
    map.on("sourcedata", onData);
    this.stopWaiting = () => {
      map.off("sourcedata", onData);
      this.stopWaiting = undefined;
    };
  }

  private adjustStyleLayers() {
    const map = this.map!;
    const props = styleProps(map);
    const groups = styleLayersOf(this.scene!);
    // The layers as the style has them, for the copies; getStyle() clones every layer, so only when a group splits.
    const specs = groups.some(({ group }) => group.split) ? new Map(map.getStyle().layers.map((l) => [l.id, l])) : undefined;
    const split = new Set<string>();
    const building = this.building;
    this.building = true; // adding a copy fires styledata
    try {
      for (const { part, group } of groups) {
        for (const id of group.layers) {
          if (!map.getLayer(id)) continue;
          if (group.split) this.splitLayer(id, part, group.split, specs!.get(id), split);
          for (const kind of ["layout", "paint"] as const) {
            for (const [property, value] of Object.entries(group[kind] ?? {})) {
              const key = `${kind}|${id}|${property}`;
              if (!this.adjusted.has(key)) {
                const own = kind === "layout" ? props.getLayoutProperty(id, property) : props.getPaintProperty(id, property);
                this.adjusted.set(key, { id, kind, property, value: own });
              }
              if (kind === "layout") props.setLayoutProperty(id, property, value);
              else props.setPaintProperty(id, property, value);
            }
          }
        }
      }
      this.leaveOutLines(); // also of the layers split just now
    } finally {
      this.building = building;
    }
  }

  /** `split`: the features `split.filter` picks move from the style layer `id` into a copy right above it. */
  private splitLayer(id: string, part: string, split: Scene3dSplit, spec: LayerSpecification | undefined, done: Set<string>) {
    const map = this.map!;
    if (done.has(id)) {
      this.warnOnce(`split-${id}`, `Scene3dControl: style layer "${id}" is split more than once, only the first split applies`);
      return;
    }
    done.add(id);
    const copy = `${id}:${part}`;
    // A copy the style brings itself (e.g. a style taken from getStyle() of a map with this control) stays as it is.
    if (!spec || map.getLayer(copy)) return;
    const own = spec as LayerSpecification & { filter?: FilterSpecification; layout?: object; paint?: object };
    const order = map.getLayersOrder();
    map.addLayer(
      {
        ...own,
        id: copy,
        filter: own.filter ? ["all", own.filter, split.filter] : split.filter,
        layout: { ...own.layout, ...split.layout },
        paint: { ...own.paint, ...split.paint },
      } as LayerSpecification,
      order[order.indexOf(id) + 1],
    );
    this.copies.push(copy);
    const key = `filter|${id}|`;
    if (!this.adjusted.has(key)) this.adjusted.set(key, { id, kind: "filter", property: "", value: map.getFilter(id) });
    const ownFilter = this.adjusted.get(key)!.value as FilterSpecification | undefined;
    const rest = ["!", split.filter];
    map.setFilter(id, (ownFilter ? ["all", ownFilter, rest] : rest) as FilterSpecification);
  }

  private withKey(url: string): string {
    if (!this.options.apiKey) return url;
    const u = new URL(url, document.baseURI);
    if (!u.searchParams.has("api_key")) u.searchParams.set("api_key", this.options.apiKey);
    return u.href;
  }

  private modelUrl(url: string): string {
    return new URL(url, this.options.modelBase ?? document.baseURI).href;
  }

  private showState() {
    this.button?.setAttribute("aria-pressed", String(this.enabled));
  }

  private warnOnce(key: string, message: string) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    console.warn(message);
  }
}
