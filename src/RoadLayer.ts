import type { FilterSpecification } from "maplibre-gl";
import { linesOf, MeshLayer, type Cutter, type Piece, type Scope, type TileFeature } from "./MeshLayer";
import { SIGHT } from "./bridges/approaches";
import { cutter, type GroundCut } from "./groundLines";
import type { Steps } from "./mesh";
import type { DeckCourse } from "./appLines/onDecks";
import type { Look, RibbonPoint } from "./styleLines";
import { deckLabelSteps, type DeckLabels, type LabelLine } from "./bridges/labels";
import { familyOf, type Bridge } from "./bridges/network";
import { BRIDGE_PROFILES, kindOf, RAMP_WIDTH, ROAD_WIDTHS, type BridgeKind, type BridgePiece, type Ground, type Point, type Road } from "./bridges/types";
import { DECK_LAYER, Decks, decksOf, MODEL_ZOOM, ON_LANDMARK, onDecks, onModel, type LandmarkOptions } from "./landmarks/decks";

/** Size of a cell of the decks' memory in mercator units (10 m at the equator) and how many cells it holds at most. */
const MEMORY_CELL = 2.5e-7;
const MEMORY_MAX = 50000;
/** The cell itself first, then those around it. */
const NEIGHBOURS = [
  [0, 0],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

/** MapLibre draws the terrain of a tile with so many cells to a side, less than its height at a point tells. */
const TERRAIN_CELLS = 128;

/** What of the roads is neither bridge nor tunnel. */
const ON_GROUND = [
  "all",
  ["!", ["in", ["get", "crossing"], ["literal", ["bridge", "tunnel"]]]],
  ["in", ["get", "type"], ["literal", [...Object.keys(ROAD_WIDTHS), "path"]]],
] as never;

/** To about 1 cm: what is worked out around another middle of the map differs far behind that, and would count as a change. */
const rounded = (degrees: number) => Math.round(degrees * 1e7) / 1e7;

/** Names and shields that go along a line. */
const LINES = ["==", ["geometry-type"], "LineString"] as unknown as FilterSpecification;
/** The decks whose landmark is on the map. */
const SHOWN = [">=", ["zoom"], MODEL_ZOOM] as unknown as FilterSpecification;
const ALL_KINDS = Object.keys(BRIDGE_PROFILES) as BridgeKind[];

/** Where the symbols for the decks go. */
export interface LabelOptions {
  /** Source layer of the roads' names; with `onLabels` the symbols for the decks are worked out on every build. */
  labelLayer?: string;
  onLabels?: (labels: DeckLabels) => void;
}

/** Tunnels that the style draws until the terrain shows a rise above them. That on a landmark is one of its ways. */
const TUNNELS = ["all", ["==", ["get", "crossing"], "tunnel"], ["!=", ["get", "landmark"], 1]] as unknown as FilterSpecification;
const isTunnel = ({ properties }: TileFeature) => properties?.crossing === "tunnel" && properties.landmark !== 1;

/** What a layer draws instead of the style, in mercator. */
interface Taken {
  lines: Point[][];
  /** Other ways than those on the ground that `lines` are about, too. */
  from?: FilterSpecification;
  /** Tunnels. A way that runs right above one of them stays. */
  tunnels: Point[][];
  onFlat: boolean;
}

/** Which ways on the ground the layers draw instead of the style, and what the ground keeps of them. */
export class Takeover {
  private readonly taken = new Map<string, Taken>();
  private ids: (number | string)[] = [];
  private key = "";
  private last = "";

  constructor(private readonly onGround: (cut: GroundCut) => void) {}

  /** `taken` after a build; without one, only other tiles may have loaded. */
  settle(layer: string, taken: Taken | undefined, scope: Scope, cut: Cutter, query: (filter: FilterSpecification, anyZoom?: boolean) => TileFeature[]) {
    if (taken) this.taken.set(layer, taken);
    // Without terrain most of the layers draw nothing.
    const now = [...this.taken.values()].filter(({ onFlat }) => onFlat || !scope.flat);
    const all = now.flatMap(({ lines }) => lines);
    const others = now.flatMap(({ from }) => (from ? [from] : []));
    const tunnels = now.flatMap(({ tunnels }) => tunnels);
    if (!all.length && !tunnels.length && !this.key) return;
    const [withoutLines, withoutTunnels] = [all, tunnels].map((lines) => cutter(lines.map((line) => line.map(scope.fromMercator))));
    const without = (feature: TileFeature) => (isTunnel(feature) ? withoutTunnels : withoutLines);
    // Not from coarse terrain while tiles still load: every change makes MapLibre draw the ground anew.
    if (taken && scope.loaded) {
      // The ways on the ground as the layers read them anyway, and what else is asked for.
      const from = all.length ? [...query(ON_GROUND), ...(others.length ? query(["all", ["!", ON_GROUND], ["any", ...others]] as never) : [])] : [];
      if (tunnels.length) from.push(...query(TUNNELS));
      const found = from.filter((f) => f.id !== undefined && cut(f).some(({ points }) => without(f)(points).cut));
      this.ids = [...new Set(found.map(({ id }) => id!))];
    }
    const { ids } = this;
    // All they have in any tile, also in the coarser ones far away: a feature is hidden wherever it is.
    const features = ids.length ? query(["in", ["id"], ["literal", ids]] as never, true) : [];
    const key = features.map(({ id, tile }) => `${id}@${tile?.z}/${tile?.x}/${tile?.y}`).join();
    if (!taken && key === this.key) return;
    this.key = key;
    const next: GroundCut = {
      ids,
      properties: features.map(({ properties }) => ({ ...properties })),
      features: features.flatMap((feature) => {
        const rest = cut(feature).flatMap(({ points }) => without(feature)(points).rest);
        const coordinates = rest.map((line) => line.map((p) => scope.toLngLat(p).toArray().map(rounded)));
        // A plain object: the properties MapLibre hands out have no prototype, and its worker takes only those with one.
        return coordinates.length
          ? [{ type: "Feature" as const, properties: { ...feature.properties }, geometry: { type: "MultiLineString" as const, coordinates } }]
          : [];
      }),
    };
    const json = JSON.stringify(next);
    if (json === this.last) return;
    this.last = json;
    this.onGround(next);
  }
}

/** What a build of roads notes beside its mesh. */
export interface RoadsMade {
  courses?: DeckCourse[];
}

/** What bridges and tunnels share: the roads on the ground around them, and heights that hold when an end goes out of view. */
export abstract class RoadLayer<Part extends string, P extends Piece> extends MeshLayer<Part, P> {
  /** Heights seen so far, by kind and place. */
  private readonly heights = new Map<string, number>();

  protected forget() {
    this.heights.clear();
  }

  /** The way that goes on at an end may be in the next tile. */
  protected readonly reach: number = SIGHT;

  private place({ toMercator }: Scope, x: number, y: number) {
    return toMercator([x, y]).map((v) => Math.floor(v / MEMORY_CELL));
  }

  /** The length (m) of a tile's side at a zoom, and of a cell of the terrain drawn in it. */
  protected tileM({ fromMercator }: Scope, zoom: number) {
    return fromMercator([1 / 2 ** zoom, 0])[0] - fromMercator([0, 0])[0];
  }
  protected cellM(scope: Scope, zoom: number) {
    return this.tileM(scope, zoom) / TERRAIN_CELLS;
  }

  /** The height remembered for a kind at a point. */
  protected recall(scope: Scope) {
    return (kind: BridgeKind, x: number, y: number) => {
      const [cx, cy] = this.place(scope, x, y);
      for (const [i, j] of NEIGHBOURS) {
        const h = this.heights.get(`${kind}${cx + i},${cy + j}`);
        if (h !== undefined) return h;
      }
      return undefined;
    };
  }

  /** Those whose ends are all in view keep their height when the map moves on. */
  protected remember(scope: Scope, all: { kind: BridgeKind; settled: boolean; stations: { x: number; y: number; base: number }[] }[]) {
    if (this.heights.size > MEMORY_MAX) this.heights.clear();
    // Not from coarse terrain or half of an interchange while tiles still load.
    if (scope.loaded)
      for (const { kind, settled, stations } of all) if (settled) for (const s of stations) this.heights.set(`${kind}${this.place(scope, s.x, s.y)}`, s.base);
  }

  /** Where the ways on the ground are drawn by this layer instead, in mercator; set by the build. */
  protected taken: Point[][] = [];
  /** Which other ways than those on the ground it draws instead of the style. */
  protected takenFrom?: FilterSpecification;
  /** The tunnels it draws instead of the style, in mercator. */
  protected takenTunnels: Point[][] = [];
  /** Shared by the layers of the same roads: a way may lead from a bridge into a tunnel. */
  protected readonly takeover?: Takeover;

  protected settle(scope: Scope, built: boolean) {
    const taken = built ? { lines: this.taken, from: this.takenFrom, tunnels: this.takenTunnels, onFlat: this.onFlat } : undefined;
    this.takeover?.settle(this.id, taken, scope, this.cutter(scope), (filter, anyZoom) => this.query(scope, filter, undefined, anyZoom));
  }

  /** What runs on the ground: piers keep off it, and the bridges go over into it. Of the ways on landmarks only `rest`, if given. */
  protected ways(scope: Scope, rest?: BridgePiece[]): Road[] {
    const cut = this.cutter(scope);
    const roadOf = (points: Point[], look: Look): Road => {
      const type = String(look.properties.type);
      const width = type === "path" ? 0 : look.properties.ramp === 1 ? RAMP_WIDTH : (ROAD_WIDTHS[type] ?? 0);
      return { points, width, family: type === "path" ? "path" : type === "railway" ? "track" : "road", look };
    };
    const roads = this.query(scope, ON_GROUND).flatMap((feature) => {
      const look = this.lookOf(feature);
      if (rest && onModel(look)) return [];
      return cut(feature).map(({ points }) => roadOf(points, look));
    });
    const left = rest?.filter(({ properties }) => properties?.crossing !== "bridge" && properties?.crossing !== "tunnel") ?? [];
    return [...roads, ...left.map(({ points, properties = {}, tileZoom = this.tiles.tileZoom }) => roadOf(points, { properties, tileZoom }))];
  }

  /** The lines of these ways in degrees, for the lines of the app. */
  groundLines(): number[][][] {
    return this.map ? this.query({ map: this.map }, ON_GROUND).flatMap(({ geometry }) => linesOf(geometry)) : [];
  }

  /** The decks of the build under way, and those that are drawn. */
  protected courses: DeckCourse[] = [];
  private drawnCourses: DeckCourse[] = [];

  /** Note the decks of a build for the lines of the app; `points` is what the style's lines on each of them follow. */
  protected course(bridges: Bridge[], points: (i: number) => RibbonPoint[], { toMercator }: Scope) {
    this.courses = bridges.map(({ stations, width, kind, open }, i) => ({
      points: points(i).map(({ x, y, base, offset }, k) => {
        const at = toMercator([x, y]);
        return { x: at[0], y: at[1], base, offset, ground: stations[k].ground };
      }),
      half: width / 2,
      track: familyOf(kind) === "track",
      open,
    }));
  }

  /** The decks that are on the map now, in mercator. */
  decks(): DeckCourse[] {
    return this.shown ? this.drawnCourses : [];
  }

  private onDecks?: () => void;
  /** Calls `onDecks` when other decks are on the map. A build elsewhere gives them only from now on. */
  watchDecks(onDecks: () => void) {
    this.onDecks = onDecks;
    if (this.tiles.remote) this.schedule();
  }

  protected wantsCourses() {
    return !!this.onDecks;
  }
  protected made(courses: boolean): RoadsMade {
    return { courses: courses ? this.courses : undefined };
  }
  protected take({ courses = [] }: RoadsMade) {
    this.courses = courses;
  }

  protected drawn() {
    this.drawnCourses = this.courses;
    this.onDecks?.();
  }

  protected landmarks?: LandmarkOptions;
  protected otherSources() {
    return this.landmarks ? [this.landmarks.source, this.landmarks.decks()] : [];
  }
  /** Which landmarks with decks are on the map, for the key of what depends on them. */
  protected shownKey = "";

  private decksIn(scope: Scope) {
    return this.query(scope, SHOWN, DECK_LAYER, false, this.landmarks?.decks());
  }

  /** The ways on landmarks in the tiles that have the models, whole; none while no landmark with a deck is on the map. */
  protected onLandmarks(scope: Scope): BridgePiece[] {
    const { landmarks } = this;
    this.shownKey = "";
    if (!landmarks?.shown()) return [];
    const here = new Set(this.decksIn(scope).map(({ properties }) => String(properties?.id)));
    if (!here.size) return [];
    this.shownKey = `on${[...here].sort().join()}`;
    const cut = this.cutter(scope);
    return this.query(scope, ON_LANDMARK).flatMap((feature) => {
      const { properties } = feature;
      const look = this.lookOf(feature);
      const kind = kindOf(properties, ALL_KINDS);
      if (!kind || !onModel(look)) return [];
      return cut(feature).map((piece): BridgePiece => ({
        ...piece,
        kind,
        ramp: properties?.ramp === 1,
        layer: Number(properties?.layer ?? 0),
        ...look,
      }));
    });
  }

  /** What of the ways on landmarks lies on their decks, and what is left of them. */
  protected lift(onLandmarks: BridgePiece[], ground: Ground, scope: Scope): { ways: Bridge[]; rest: BridgePiece[] } {
    if (!onLandmarks.length) return { ways: [], rest: [] };
    const features = this.decksIn(scope).map(({ properties }) => properties ?? {});
    const decks = decksOf(features, scope.toLocal, ground);
    return decks.length ? onDecks(onLandmarks, new Decks(decks, onLandmarks), ground) : { ways: [], rest: onLandmarks };
  }

  /** The bridges in the tiles that lie on no model. */
  protected bridgesBeside(scope: Scope): { points: Point[]; kind: BridgeKind }[] {
    const cut = this.cutter(scope);
    return this.query(scope, ["==", ["get", "crossing"], "bridge"] as never).flatMap((feature) => {
      const kind = onModel(this.lookOf(feature)) ? undefined : kindOf(feature.properties, ALL_KINDS);
      return kind ? cut(feature).map(({ points }) => ({ points, kind })) : [];
    });
  }

  /** The arrows, names and shields that belong on the decks. */
  protected *label(bridges: Bridge[], pieces: BridgePiece[], scope: Scope, { labelLayer, onLabels }: LabelOptions): Steps<void> {
    if (!labelLayer || !onLabels) return;
    const { sourceLayer } = this.tiles;
    const cut = this.cutter(scope);
    const lines: LabelLine[] = pieces.map(({ points, properties = {} }) => ({ points, properties, sourceLayer, name: false, symbols: true }));
    if (bridges.length)
      for (const feature of this.query(scope, LINES, labelLayer)) {
        const properties: Record<string, unknown> = feature.properties ?? {};
        const { name, ref } = properties;
        for (const { points } of cut(feature)) lines.push({ points, properties, sourceLayer: labelLayer, name: !!name, symbols: !!ref });
      }
    yield;
    const { map, toLngLat } = scope;
    onLabels(yield* deckLabelSteps(bridges, lines, { toLngLat, exaggeration: map.getTerrain()?.exaggeration ?? 1, lat: map.getCenter().lat }));
  }
}
