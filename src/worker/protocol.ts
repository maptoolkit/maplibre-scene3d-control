import type { LineLayerSpecification } from "maplibre-gl";
import type { GroundCut } from "../groundLines";
import type { DeckLabels } from "../bridges/labels";
import type { Look } from "../styleLines";
import type { FarGift, FarWant } from "../tunnels/far";

/** The kinds of layer the worker can build. */
export type BuildKind = "bridges" | "tunnels" | "lifts" | "landmarks";

/** A tile of a vector source, `data` being the number of what it holds. */
export interface TileView {
  z: number;
  x: number;
  y: number;
  overscaledZ: number;
  data: number;
}

/** Where a tile takes its heights from: a tile of the terrain's source, its own or a coarser one. */
export interface DemView {
  z: number;
  x: number;
  y: number;
  data: number;
}

/** The terrain as it is drawn, and what there is beside that. */
export interface TerrainView {
  source: string;
  /** As the app has set it, and as the heights have it. */
  exaggeration?: number;
  scale: number;
  /** The tiles that are drawn, by wrap/z/x/y; `null` where the heights have not loaded. */
  drawn: [key: string, tile: { z: number; x: number; y: number }, dem: DemView | null][];
  /** Zooms of these tiles, the finest first. */
  zooms: number[];
  /** The zoom of the tiles that heights beside the drawn ones are asked for, that of the source's tiles for them, and the heights by z/x/y of these. */
  otherZoom: number;
  otherSourceZoom: number;
  others: [key: string, dem: DemView][];
}

/** All that a build reads from the map, as it is at one moment. */
export interface MapView {
  center: [number, number];
  zoom: number;
  loaded: boolean;
  globalState: Record<string, unknown>;
  terrain: TerrainView | null;
  covering: { canonical: { z: number; x: number; y: number }; overscaledZ: number }[];
  /** The tiles of the vector sources in the order in which MapLibre asks them. */
  sources: Record<string, TileView[]>;
}

/** Heights of a terrain tile as MapLibre keeps them: packed pixels with a border of two. */
export interface DemData {
  stride: number;
  /** What the channels count, and what is taken off. */
  unpack: [number, number, number, number];
  data: Uint32Array;
}

/** What is new since the last message; what a view no longer names is forgotten. */
export interface DataMessage {
  type: "view";
  view: MapView;
  tiles: { id: number; buffer: ArrayBuffer; promoteId?: string | Record<string, string> }[];
  dems: ({ id: number } & DemData)[];
  /** Borders that a neighbour has filled since. */
  borders: { id: number; border: Uint32Array }[];
}

export interface AddMessage {
  type: "add";
  id: string;
  kind: BuildKind;
  options: Record<string, unknown>;
  takeover: boolean;
  labels: boolean;
  /** The source layer of the names that go with the lines. */
  names?: string;
  landmarks?: string;
}

export interface BuildMessage {
  type: "build";
  id: string;
  /** Number of the style's lines, and what they are when they are new. */
  lines?: number;
  layers?: { layers: LineLayerSpecification[]; globalState: Record<string, unknown> };
  shown: boolean;
  decks?: string;
  /** Whether the courses of the decks are asked for as well. */
  courses: boolean;
}

/** Asks for the lines of what the builds of a layer do not have; answered at once, also in the middle of a build. */
export type FirstMessage = Omit<BuildMessage, "type"> & { type: "first" };

/** `clear`: another scene; what comes after it bears its number. */
export type ToWorker =
  | DataMessage
  | AddMessage
  | BuildMessage
  | FirstMessage
  | { type: "remove"; id: string }
  | { type: "clear"; run: number }
  | { type: "far"; id: string; gift: FarGift };

/** What a build gives the map. */
export interface Built {
  /** See `pack`. */
  mesh: ArrayBuffer;
  ribbons?: Float32Array;
  /** See `boxesOf`, of the mesh and of the ribbons. */
  boxes: Float32Array;
  ribbonBoxes?: Float32Array;
  origin: [number, number];
  flat: boolean;
}

/** The style's lines of what has no mesh yet. */
export interface First {
  ribbons: Float32Array;
  ribbonBoxes: Float32Array;
  origin: [number, number];
}

export interface DoneMessage {
  type: "done";
  id: string;
  /** Missing when nothing has changed. */
  built?: Built;
  /** What is not in `built`. */
  first?: First;
  /** What the layer itself notes of a build; also without one, if it was not asked for before. */
  made?: unknown;
  /** How long it took (ms). */
  took: number;
  lines?: number;
  /** The rows the style's lines got since the last answer. */
  rows: { layer: number; look: Look }[];
  error?: string;
}

export interface FirstDoneMessage extends Pick<DoneMessage, "id" | "first" | "lines" | "rows"> {
  type: "first";
}

export type FromWorker = (
  | DoneMessage
  | FirstDoneMessage
  | { type: "ground"; cut: GroundCut }
  | { type: "labels"; labels: DeckLabels }
  | { type: "names"; cut?: GroundCut; labels?: DeckLabels }
  /** All of a build is done, also what the mesh did not wait for. */
  | { type: "rested"; id: string }
  /** Tiles beyond the view that a layer asks for. */
  | { type: "far"; id: string; wants: FarWant[] }
) & { run: number };
