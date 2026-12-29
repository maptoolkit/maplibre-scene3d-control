import type { FilterSpecification } from "maplibre-gl";

/** What a bridge is made of. `motorway` is the surface of all major roads, `ramp` that of the white ones; all `DECK_PARTS` have one colour. */
export type BridgePart = "structure" | "motorway" | "ramp" | "ballast" | "path" | "steel";

/** How a bridge carries its deck. `viaduct`: arches where the tiles call it one and it stands high enough, else like `girder`. */
export type BridgeConstruction = "girder" | "viaduct";

/** How a bridge is built, as far as the tiles tell (`structure`, from OSM's `bridge:structure` and `bridge`). */
export const BRIDGE_STRUCTURES = [
  "arch",
  "beam",
  "boardwalk",
  "cable-stayed",
  "cantilever",
  "clapper",
  "covered",
  "floating",
  "humpback",
  "movable",
  "simple-suspension",
  "suspension",
  "trestle",
  "truss",
  "viaduct",
] as const;
export type BridgeStructure = (typeof BRIDGE_STRUCTURES)[number];
export const structureOf = (properties: Record<string, unknown> | null) => BRIDGE_STRUCTURES.find((s) => s === properties?.structure);

/** What a kind of bridge looks like. Lengths in metres. Heights are fixed offsets; the terrain decides the rest. */
export interface BridgeProfile {
  construction: BridgeConstruction;
  /** Width of the deck between its outer edges. */
  width: number;
  /** A one-lane link road (`ramp`), where it differs. */
  ramp?: { width: number; surface: BridgePart };
  surface: BridgePart;
  /** Parapet along both edges: height above the deck and thickness. */
  parapet: { height: number; width: number };
  /** Whether it goes along with a road bridge where it runs on or right beside one, instead of standing on its own. */
  shares?: boolean;
  /** The span between two piers grows with the height above the ground, within these limits. */
  span: { min: number; max: number; perHeight: number };
  /** Thickness of the girder at most; a long span has a thicker one. */
  depth?: number;
  /** Higher above the ground than this it hangs between its ends, without piers. */
  hangsFrom?: number;
  /** Up to this length a bridge gets by without piers. */
  freeSpan: number;
  /** Steepest slope a bridge on flat ground may take to rise above what it crosses. */
  grade: number;
  /** Height above the ground a bridge aims for where the terrain does not show what it crosses. */
  clearance: number;
}

const RAIL = {
  width: 6,
  surface: "ballast",
  parapet: { height: 0.6, width: 0.4 },
  span: { min: 20, max: 45, perHeight: 1.2 },
  freeSpan: 25,
  grade: 0.015,
  clearance: 5.5,
} as const;

const ROAD = {
  construction: "girder",
  span: { min: 20, max: 80, perHeight: 1.6 },
  freeSpan: 35,
  grade: 0.05,
  clearance: 5,
} as const;

/** The profile per kind of bridge. New kinds go here and into {@link BRIDGE_TYPES}, most important first. */
export const BRIDGE_PROFILES = {
  motorway: {
    construction: "girder",
    width: 12,
    ramp: { width: 7, surface: "ramp" },
    surface: "motorway",
    parapet: { height: 1, width: 0.4 },
    span: { min: 30, max: 120, perHeight: 1.6 },
    freeSpan: 45,
    grade: 0.04,
    clearance: 5.5,
  },
  railway: { ...RAIL, construction: "viaduct" },
  // Elevated city railways stand on girders, however high.
  light_rail: { ...RAIL, construction: "girder" },
  trunk: { ...ROAD, width: 11, ramp: { width: 7, surface: "ramp" }, surface: "motorway", parapet: { height: 1, width: 0.4 } },
  primary: { ...ROAD, width: 10, ramp: { width: 6.5, surface: "ramp" }, surface: "motorway", parapet: { height: 1, width: 0.35 } },
  secondary: { ...ROAD, width: 9, ramp: { width: 6, surface: "ramp" }, surface: "ramp", parapet: { height: 1, width: 0.3 } },
  tertiary: { ...ROAD, width: 8, ramp: { width: 6, surface: "ramp" }, surface: "ramp", parapet: { height: 1, width: 0.3 } },
  minor: { ...ROAD, width: 6.5, surface: "ramp", parapet: { height: 1, width: 0.25 } },
  service: { ...ROAD, width: 4.5, surface: "ramp", parapet: { height: 1, width: 0.2 } },
  track: { ...ROAD, width: 4, surface: "ramp", parapet: { height: 1, width: 0.2 } },
  tram: { ...RAIL, construction: "girder", width: 4, parapet: { height: 0.6, width: 0.3 }, shares: true },
  path: {
    construction: "girder",
    width: 3,
    surface: "path",
    parapet: { height: 1.1, width: 0.15 },
    shares: true,
    span: { min: 15, max: 50, perHeight: 1.8 },
    freeSpan: 25,
    depth: 0.9,
    hangsFrom: 30,
    grade: 0.06,
    clearance: 4.5,
  },
  steps: {
    construction: "girder",
    width: 2.5,
    surface: "path",
    parapet: { height: 1.1, width: 0.15 },
    span: { min: 15, max: 50, perHeight: 1.8 },
    freeSpan: 25,
    depth: 0.9,
    grade: 0,
    clearance: 0,
  },
} as const satisfies Record<string, BridgeProfile>;

export type BridgeKind = keyof typeof BRIDGE_PROFILES;

/** The `type` and, where it takes one, the `subtype`s of a kind in the source layer `road`. */
const BRIDGE_TYPES: Record<BridgeKind, { type: string; subtypes?: string[] }> = {
  motorway: { type: "motorway" },
  railway: { type: "railway", subtypes: ["rail", "narrow_gauge", "preserved"] },
  light_rail: { type: "railway", subtypes: ["light_rail", "subway", "monorail"] },
  trunk: { type: "trunk" },
  primary: { type: "primary" },
  secondary: { type: "secondary" },
  tertiary: { type: "tertiary" },
  minor: { type: "minor" },
  service: { type: "service" },
  track: { type: "track" },
  tram: { type: "railway", subtypes: ["tram"] },
  path: { type: "path", subtypes: ["path", "footway", "cycleway", "bridleway"] },
  // Also those on the ground that lead up to a path's bridge, see STAIRS_FILTER.
  steps: { type: "steps" },
};

/** The `type` of a kind in the tiles. */
export const typeOf = (kind: BridgeKind) => BRIDGE_TYPES[kind].type;

/** The kind of a bridge in the tiles, if it is one of `kinds`. */
export function kindOf(properties: Record<string, unknown> | null, kinds: readonly BridgeKind[]): BridgeKind | undefined {
  return kinds.find((k) => {
    const { type, subtypes } = BRIDGE_TYPES[k];
    return properties?.type === type && (!subtypes || subtypes.includes(String(properties.subtype)));
  });
}

/** The features of these kinds. */
export const ofKinds = (kinds: readonly BridgeKind[]) => [
  "any",
  ...kinds.map((k) => {
    const { type, subtypes } = BRIDGE_TYPES[k];
    const isType = ["==", ["get", "type"], type];
    return subtypes ? ["all", isType, ["in", ["get", "subtype"], ["literal", subtypes]]] : isType;
  }),
];

/** The kinds of long bridges. Of them the distance shows too much for the deck to end with the finer tiles. */
const FAR_KINDS: readonly BridgeKind[] = ["motorway", "railway", "trunk", "primary"];
/** The zoom of the tiles from which on {@link FAR_KINDS} have a deck, if the other kinds have one from `tileZoom` on. */
export const farZoom = (tileZoom: number) => tileZoom - 1;

/** The kinds with bridges and tunnels long enough to be seen from afar. City railways are not among them: their tunnels run under level streets. */
const LONG_KINDS: readonly BridgeKind[] = [...FAR_KINDS, "secondary", "tertiary"];
export const longKinds = <K extends BridgeKind>(kinds: readonly K[]): K[] => kinds.filter((k) => LONG_KINDS.includes(k));

/**
 * The bridges of these kinds in tiles from `tileZoom` on, with `far` the long ones in all tiles; the layer builds them and the style's lines leave them out.
 * Also those on the deck of a landmark (`landmark` = 1, as on the labels): the layer builds none there while the landmark shows.
 */
export function bridgeFilter(kinds: readonly BridgeKind[], tileZoom: number, far: boolean): FilterSpecification {
  const long = far ? longKinds(kinds) : [];
  const from = [">=", ["zoom"], tileZoom];
  return ["all", long.length ? ["any", from, ofKinds(long)] : from, ["==", ["get", "crossing"], "bridge"], ofKinds(kinds)] as unknown as FilterSpecification;
}
/** Whether a bridge of a kind has a deck in a tile of this zoom; from afar it is only a line. */
export const hasDeck = (kind: BridgeKind, zoom: number, tileZoom: number) => zoom >= (FAR_KINDS.includes(kind) ? farZoom(tileZoom) : tileZoom);
/** Those of {@link bridgeFilter} that have one. */
export function deckFilter(kinds: readonly BridgeKind[], tileZoom: number): FilterSpecification {
  const early = kinds.filter((k) => FAR_KINDS.includes(k));
  const inTiles = ["any", [">=", ["zoom"], tileZoom], ...(early.length ? [["all", [">=", ["zoom"], farZoom(tileZoom)], ofKinds(early)]] : [])];
  return ["all", inTiles, ["==", ["get", "crossing"], "bridge"], ofKinds(kinds)] as unknown as FilterSpecification;
}

/** Platforms on a bridge: beside its tracks they are as high as those. */
export const PLATFORM_FILTER = ["all", ["==", ["get", "subtype"], "platform"], ["==", ["get", "crossing"], "bridge"]] as unknown as FilterSpecification;

/** The outlines of bridges (`man_made=bridge`) in the tiles that have bridges with a deck: they lie on the ground, which the bridges leave. */
export const bridgeAreaFilter = (tileZoom: number) => ["all", [">=", ["zoom"], farZoom(tileZoom)], ["==", ["get", "type"], "bridge"]];

/** Those outlines that tell how the bridge is built: many bridges have it only there. */
export const STRUCTURE_AREA_FILTER = ["all", ["==", ["get", "type"], "bridge"], ["has", "structure"]] as unknown as FilterSpecification;

/** Steps on the ground; those that end where a path's bridge does lead up to it. */
export const STAIRS_FILTER = ["all", ["==", ["get", "type"], "steps"], ["!", ["has", "crossing"]], ["!", ["has", "indoor"]]] as unknown as FilterSpecification;

/** The parts that are the surface of a deck. The style's lines lie on them; they show beside and between these. */
export const DECK_PARTS: readonly BridgePart[] = ["motorway", "ramp", "ballast", "path"];
/** ... in a style without a layer for the areas of bridges, see `BridgeAreaColor`. */
const DECK_COLOR = "hsl(45, 5%, 77%)";

/** The defaults, CSS colours. All but `steel` follow the style's layer for the areas of bridges, if it has one. */
export const BRIDGE_COLORS: Record<BridgePart, string> = {
  structure: "#f0efeb",
  motorway: DECK_COLOR,
  ramp: DECK_COLOR,
  ballast: DECK_COLOR,
  path: DECK_COLOR,
  steel: "#c3c5c9",
};

/** `bridges_3d.colors`: CSS colours, one for all decks. */
export interface BridgeColors {
  deck?: string;
  structure?: string;
  steel?: string;
}

/** The colours of the parts, without what else a scene names: the styles still bring one per kind of way (`motorway`, `ramp`, `path`). */
export function partColors({ deck, structure, steel }: BridgeColors = {}): Partial<Record<BridgePart, string>> {
  return { structure, steel, ...Object.fromEntries(DECK_PARTS.map((part) => [part, deck])) };
}

/** Metres in a local plane, x to the east, y to the north. */
export type Point = [x: number, y: number];

/** A bridge line as one tile holds it. */
export interface BridgePiece {
  points: Point[];
  kind: BridgeKind;
  ramp?: boolean;
  /** The OSM `layer`: which of two crossing bridges is on top. */
  layer?: number;
  structure?: BridgeStructure;
  /** What the tiles say of the road, and the zoom of the tile. */
  properties?: Record<string, unknown>;
  tileZoom?: number;
  /** Whether it has no deck: the map is too far away. */
  bare?: boolean;
  /** The height of the deck of a landmark that the start / the end joins. */
  meets?: [start: number | undefined, end: number | undefined];
  /** Of stairs in several flights: the level stretches between them. */
  landings?: Point[][];
  /** Whether the start / the end was cut at the edge of a tile whose neighbour has not loaded. */
  open?: [start: boolean, end: boolean];
  /** Whether the start / the end was cut at the edge of a tile. */
  cut?: [start: boolean, end: boolean];
  /** Which tiles around its ends have not loaded; another value asks for a rebuild. */
  missing?: string;
}

/** What runs on the ground: piers keep off it, and bridges go over into it. */
export interface Road {
  points: Point[];
  /** 0 for a path, on which piers may stand. */
  width: number;
  family?: "road" | "track" | "path";
  /** What the tiles say of it, and the zoom of the tile. */
  look?: { properties: Record<string, unknown>; tileZoom: number };
}

/** Widths (m) of what runs on the ground, by the `type` in the tiles. Piers may stand on what is not here. */
export const ROAD_WIDTHS: Record<string, number> = {
  motorway: 12,
  trunk: 11,
  primary: 10,
  secondary: 9,
  tertiary: 8,
  minor: 6,
  service: 4,
  railway: 5,
};
/** Of a link road (`ramp`) of any type. */
export const RAMP_WIDTH = 7;

/** Terrain height at a point, without exaggeration; undefined where no terrain has loaded. */
export type Ground = (x: number, y: number) => number | undefined;
