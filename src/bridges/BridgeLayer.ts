import type { FilterSpecification } from "maplibre-gl";
import { WIDTHS_MAX, type Scope, type TileOptions } from "../MeshLayer";
import { areaOf } from "../area";
import { overhangs } from "../groundLines";
import { RoadLayer, type LabelOptions, type RoadsMade, type Takeover } from "../RoadLayer";
import { meetings, onModel, type LandmarkOptions } from "../landmarks/decks";
import { bendsOf, looksAlong, sidesOf, type Look, type Ribbon } from "../styleLines";
import type { BridgeAreaColor } from "./deckColor";
import { BRIDGE_PARTS, framesOf, type Course, type Spread } from "./frames";
import type { Steps } from "../mesh";
import { deckRibbon, meshSteps } from "./mesh";
import { levelOf, type OutlinesAt } from "./groups";
import { bridgeLineSteps, type BridgeLine } from "./lines";
import { platformsBeside } from "./platforms";
import { placeTowers, type KnownRun } from "./structures";
import { bridgeSteps, familyOf, Grid, SNAP_M, type Bridge } from "./network";
import {
  BRIDGE_COLORS,
  BRIDGE_PROFILES,
  bridgeAreaFilter,
  bridgeFilter,
  DECK_PARTS,
  deckFilter,
  farZoom,
  hasDeck,
  kindOf,
  longKinds,
  ofKinds,
  partColors,
  PLATFORM_FILTER,
  STAIRS_FILTER,
  STRUCTURE_AREA_FILTER,
  typeOf,
  structureOf,
  type BridgeColors,
  type BridgeKind,
  type BridgePart,
  type BridgePiece,
  type BridgeProfile,
  type BridgeStructure,
  type Ground,
  type Point,
  type Road,
} from "./types";

/** A deck gets no more than this many times as wide towards its end. */
const FLARE_MAX = 2;
/** How many stretches between towers the layer keeps in mind. */
const KNOWN_MAX = 200;
/** The types of water with ships. Lakes and lagoons have low bridges, however wide they are, and the sea has both kinds. */
const SHIP_WATER = ["river", "harbour"];

/** Size (m) of the cells in which it looks for outlines. */
const OUTLINE_CELL = 100;
/** Tunnels, also those through buildings above the ground. */
const PASSAGE_FILTER = ["==", ["get", "crossing"], "tunnel"] as unknown as FilterSpecification;
const ALL_KINDS = Object.keys(BRIDGE_PROFILES) as BridgeKind[];
/** Ways that share a point of the data are this close (m) in the tiles, which round it. */
const SHARED_M = 0.25;
/** A bridge that is only a line lies above the terrain as it is drawn if it is no more than this many of its cells inside. */
const ABOVE_CELLS = 1.5;
/** ... and begins at a deck if that ends this close (m). */
const AT_DECK_M = 20;
/** So many of their stations are made into lines at a time. */
const STEP_STATIONS = 6000;
export interface BridgeLayerOptions extends TileOptions, LabelOptions {
  id: string;
  kinds: readonly BridgeKind[];
  colors?: BridgeColors;
  /** The colour the style gives the areas of bridges, for what `colors` does not name. */
  areaColor?: BridgeAreaColor;
  /** The landmarks: a bridge that has a model gets no generic one. */
  landmarks?: LandmarkOptions;
  /** Gets the ways on the ground that decks take over beyond their bridges. */
  takeover?: Takeover;
}

/** Draws the bridges of a vector source's roads as generic 3D bridges over the map's terrain. */
export class BridgeLayer extends RoadLayer<BridgePart, BridgePiece> {
  constructor(private readonly options: BridgeLayerOptions) {
    super(
      options.id,
      { ...options, tileZoom: farZoom(options.tileZoom) },
      { parts: BRIDGE_PARTS, defaults: BRIDGE_COLORS, colors: partColors(options.colors), unlit: DECK_PARTS },
    );
    this.takeover = options.takeover;
    this.landmarks = options.landmarks;
  }
  protected readonly takeover?: Takeover;

  /** The zoom the mesh is built for, in steps: which decks touch and where piers find room depends on their widths. */
  private step = 0;
  /** The widths of the roads on the decks: what the style draws, and how far (m) it reached to each side in the build. */
  private widths: { look: Look; half: number }[] = [];
  private widened = { key: "", by: new Float32Array(WIDTHS_MAX) };
  /** ... of the mesh that is being built. */
  private built: typeof this.widths = [];

  /** The decks, and what carries them, in the colour of the bridges on the flat map. */
  protected recolor(own: Float32Array, zoom: number, globalState: Record<string, unknown>) {
    const color = this.options.areaColor?.at(zoom, globalState);
    if (!color) return own;
    const colors = own.slice();
    const set = partColors(this.options.colors);
    BRIDGE_PARTS.forEach((part, i) => {
      if (part !== "steel" && !set[part]) colors.set(color, i * 4);
    });
    return colors;
  }

  protected made(courses: boolean): RoadsMade & { widths?: BridgeLayer["widths"] } {
    return { ...super.made(courses), widths: this.built };
  }
  protected take(made: ReturnType<BridgeLayer["made"]>) {
    super.take(made);
    this.built = made.widths ?? [];
  }

  protected drawn() {
    super.drawn();
    this.widths = this.built;
    this.widened.key = "";
  }

  protected keyOf({ kind, structure, properties, bare }: BridgePiece) {
    if (bare) return `${kind}~`;
    return `${kind}${structure ?? ""}${this.step}${properties?.landmark === 1 ? this.shownKey : ""}`;
  }

  /** As wide as the style draws the road at every zoom. */
  protected wider(zoom: number, latitude: number, globalState: Record<string, unknown>) {
    const lines = this.options.lines?.();
    const key = `${zoom}|${lines?.usesState ? JSON.stringify(globalState) : ""}`;
    if (lines && key !== this.widened.key) {
      const by = new Float32Array(WIDTHS_MAX);
      this.widths.forEach(({ look, half }, i) => (by[i] = lines.reachOf(look, zoom, latitude, globalState) - half));
      this.widened = { key, by };
    }
    return this.widened.by;
  }

  /** The width of a road's deck: that of the widest line on it. None where the style draws nothing there. */
  private spreads({ map }: Scope) {
    const lines = this.options.lines?.();
    const [zoom, latitude, globalState] = [map.getZoom(), map.getCenter().lat, map.getGlobalState?.() ?? {}];
    const known = new Map<number[], Spread>();
    // Those of the mesh on the map stay until this one is: a build takes its time.
    const widths: typeof this.widths = (this.built = []);
    return (looks: (Look | undefined)[]): Spread | undefined => {
      let widest: Spread | undefined;
      for (const look of new Set(looks)) {
        if (!lines || !look) continue;
        const rows = lines.linesOf(look);
        let spread = known.get(rows);
        if (!spread) {
          const half = lines.reachOf(look, zoom, latitude, globalState);
          // Looks as wide as each other at two zooms are so at all.
          const far = lines.reachOf(look, zoom - 2, latitude, globalState);
          let index = widths.findIndex((w) => Math.abs(w.half - half) < 0.01 && Math.abs(lines.reachOf(w.look, zoom - 2, latitude, globalState) - far) < 0.01);
          if (index < 0) index = Math.min(WIDTHS_MAX, widths.push({ look, half })) - 1;
          known.set(rows, (spread = { half, index }));
        }
        if (spread.half > (widest?.half ?? 0)) widest = spread;
      }
      return widest;
    };
  }

  /**
   * How much wider than a deck its road is at the ends on the ground: near the camera of a tilted map the tiles have a
   * higher zoom than the map, and MapLibre takes widths that depend on the kind of road for that one.
   */
  private flares({ map, toMercator }: Scope) {
    const lines = this.options.lines?.();
    const [zoom, latitude, globalState] = [map.getZoom(), map.getCenter().lat, map.getGlobalState?.() ?? {}];
    const tiles = new Map<string, number>();
    for (const { canonical, overscaledZ } of map.coveringTiles?.({ tileSize: 512 }) ?? [])
      if (overscaledZ > zoom) tiles.set(`${canonical.z}/${canonical.x}/${canonical.y}`, overscaledZ);
    const zooms = new Set([...tiles.keys()].map((key) => Number(key.split("/")[0])));
    const flareOf = ({ x, y }: { x: number; y: number }, look: Look | undefined) => {
      const at = toMercator([x, y]);
      for (const z of zooms) {
        const tileZoom = tiles.get(`${z}/${Math.floor(at[0] * 2 ** z)}/${Math.floor(at[1] * 2 ** z)}`);
        if (!tileZoom || !look || !lines) continue;
        const wider = lines.reachOf(look, zoom, latitude, globalState, tileZoom) / lines.reachOf(look, zoom, latitude, globalState);
        return wider > 1 ? Math.min(FLARE_MAX, wider) : 1;
      }
      return 1;
    };
    return ({ stations, abutment }: Bridge, looks: (Look | undefined)[]): Bridge["flare"] => {
      if (!tiles.size || !lines) return undefined;
      const last = stations.length - 1;
      const flare: Bridge["flare"] = [abutment[0] ? flareOf(stations[0], looks[0]) : 1, abutment[1] ? flareOf(stations[last], looks[last - 1]) : 1];
      return flare[0] > 1 || flare[1] > 1 ? flare : undefined;
    };
  }

  /** The ways on landmarks, also those that are no bridges in the tiles. */
  private flagged: BridgePiece[] = [];

  /** Whether the map is close enough for bridges with decks and piers. Else they are only the style's lines at their height. */
  private near = true;
  /** Whether the last build left ways to the decks of landmarks. */
  private hasLandmarks = false;

  protected *build(pieces: BridgePiece[], ground: Ground, scope: Scope): Steps<Float32Array> {
    const decks = pieces.filter(({ bare }) => !bare);
    let mesh: Float32Array = new Float32Array(0);
    if (this.near) mesh = yield* this.buildDecks(decks, ground, scope);
    else {
      this.ribbons = [];
      this.courses = [];
      this.taken = [];
      this.takenFrom = undefined;
      this.built = [];
      yield* this.label([], [], scope, this.options);
    }
    this.naming = { sort: "bridges", courses: [], roads: [] };
    if (decks.length === pieces.length) return mesh;
    yield;
    yield* this.buildLines(
      pieces.filter(({ bare }) => bare),
      ground,
      scope,
    );
    return mesh;
  }

  /** The bridges without decks, on top of what there is of the others. */
  private *buildLines(pieces: BridgePiece[], ground: Ground, scope: Scope): Steps<void> {
    const exaggeration = scope.map.getTerrain()?.exaggeration ?? 1;
    const ends = new Grid<{ p: Point; height: number }>(AT_DECK_M);
    for (const { points } of this.ribbons)
      for (const { x, y, base, offset } of [points[0], points[points.length - 1]]) ends.add(x, y, { p: [x, y], height: base + offset / exaggeration });
    const deckAt = ([x, y]: Point) => ends.near(x, y).find(({ p }) => Math.hypot(p[0] - x, p[1] - y) < AT_DECK_M)?.height;
    const lines = yield* this.linesOf(pieces, ground, scope, deckAt);
    this.naming = {
      sort: "bridges",
      courses: lines.map(({ kind, stations, looks }) => ({
        type: typeOf(kind),
        zoom: Math.min(...looks.map(({ tileZoom }) => tileZoom)),
        points: stations.map(({ x, y, base }) => ({ x, y, height: base * exaggeration })),
        apart: Math.max(...stations.map(({ base, ground }) => Math.abs(base - ground))) * exaggeration,
      })),
      roads: [],
    };
    let made = 0;
    for (const line of lines) {
      const { kind, ramp, stations, looks, open } = line;
      if (made > STEP_STATIONS) {
        made = 0;
        yield;
      }
      made += stations.length;
      const zoom = Math.min(...looks.map(({ tileZoom }) => tileZoom));
      this.ribbons.push(this.ribbonOf(line, scope));
      const profile: BridgeProfile = BRIDGE_PROFILES[kind];
      this.courses.push({
        points: stations.map(({ x, y, base, ground }) => {
          const at = scope.toMercator([x, y]);
          return { x: at[0], y: at[1], base, offset: 0, ground };
        }),
        half: ((ramp && profile.ramp?.width) || profile.width) / 2,
        track: familyOf(kind) === "track",
        open,
        zoom,
      });
    }
  }

  /** The course of bridges without decks. `deckAt`: how high a deck is that ends at a point. */
  private *linesOf(pieces: BridgePiece[], ground: Ground, scope: Scope, deckAt: (p: Point) => number | undefined): Steps<BridgeLine[]> {
    const recall = this.recall(scope);
    const atDecks = pieces.map((piece): BridgePiece => {
      const { points, cut, open } = piece;
      const isAt = [points[0], points[points.length - 1]].map((p, i) => !!open?.[i] || (!!cut?.[i] && deckAt(p) !== undefined));
      return { ...piece, open: isAt as [boolean, boolean] };
    });
    return yield* bridgeLineSteps(
      atDecks,
      ground,
      (kind, x, y) => deckAt([x, y]) ?? recall(kind, x, y),
      (zoom) => this.tileM(scope, zoom),
    );
  }

  private ribbonOf({ stations, looks }: BridgeLine, scope: Scope): Ribbon {
    const zoom = Math.min(...looks.map(({ tileZoom }) => tileZoom));
    const bends = bendsOf(stations, looks);
    const sides = sidesOf(bends.stations);
    return {
      points: bends.stations.map(({ x, y, at, base }, i) => ({ x, y, at, base, side: sides[i], offset: 0 })),
      looks: bends.looks,
      farther: -ABOVE_CELLS * this.cellM(scope, zoom),
    };
  }

  protected firstPieces(scope: Scope) {
    return this.fromAfar(scope, false);
  }
  protected *first(pieces: BridgePiece[], ground: Ground, scope: Scope, heightAt: (p: Point) => number | undefined): Steps<Ribbon[]> {
    // Without shadows where the deck that follows has none either.
    const whole = scope.map.getZoom() >= this.options.tileZoom;
    return (yield* this.linesOf(pieces, ground, scope, heightAt)).map((line) => ({ ...this.ribbonOf(line, scope), whole }));
  }
  /** The ways on landmarks are for another layer. */
  protected draws(piece: BridgePiece) {
    return !this.hasLandmarks || !onModel(piece);
  }

  /** In steps: a city's bridges take long enough for the map to stutter. */
  private *buildDecks(all: BridgePiece[], ground: Ground, scope: Scope): Steps<Float32Array> {
    const { ways: lifted, rest } = this.lift(this.flagged, ground, scope);
    this.hasLandmarks = lifted.length > 0;
    const ways = this.ways(scope, lifted.length ? rest : undefined);
    const pieces = lifted.length ? this.besideLandmarks(all, lifted, rest, scope) : all;
    yield;
    const bridges = yield* bridgeSteps(pieces, ground, this.recall(scope), ways, this.water(scope, SHIP_WATER), this.outlines(scope), this.passages(scope));
    this.remember(scope, bridges);
    yield;
    yield* this.label([...bridges, ...lifted], [...pieces, ...this.flagged], scope, this.options);
    yield;
    this.taken = overhangs(bridges, scope.map.getTerrain()?.exaggeration ?? 1).map((line) => line.map(scope.toMercator));
    const platforms = platformsBeside(this.platforms, bridges, ground);
    this.taken.push(...platforms.map(({ piece }) => piece.points.map(scope.toMercator)));
    this.takenFrom = platforms.length ? PLATFORM_FILTER : undefined;
    // The style's own lines are on all decks, and that of a road is as wide as they are.
    const bare = this.options.models === false;
    const hasRoutes = this.options.lines?.().hasRoutes ?? false;
    const looks = looksAlong(
      pieces.map(({ points, kind, properties = {}, tileZoom = this.tiles.tileZoom }) => ({ points, kind, properties, tileZoom })),
      (hasRoutes ? ways : []).flatMap(({ points, family, look }) => (family && look ? [{ points, kind: family, ...look }] : [])),
    );
    const spreadOf = this.spreads(scope);
    const flareOf = this.flares(scope);
    const spreads = new Map<Bridge, Spread | undefined>();
    const courses = new Map<Bridge, Course>();
    const ribbonOf = (bridge: Bridge, along: (Look | undefined)[], spread?: Spread) => {
      const course = framesOf(bridge, spread);
      courses.set(bridge, course);
      return deckRibbon(bridge, along, bare, spread, course);
    };
    this.ribbons = bridges.map((bridge) => {
      const family = familyOf(bridge.kind);
      const along = looks(bridge.kind, bridge.stations, family);
      const spread = !bare && family === "road" ? spreadOf(along) : undefined;
      spreads.set(bridge, spread);
      if (spread) bridge.flare = flareOf(bridge, along);
      return ribbonOf(bridge, along, spread);
    });
    this.course(bridges, (i) => this.ribbons[i].points, scope);
    for (const { piece, bridge } of platforms) {
      const { properties = {}, tileZoom = this.tiles.tileZoom } = piece;
      this.ribbons.push(ribbonOf(bridge, Array(bridge.stations.length - 1).fill({ properties, tileZoom })));
    }
    yield;
    return yield* meshSteps(
      bare ? [] : [...bridges, ...platforms.map(({ bridge }) => bridge)],
      ways.filter((way) => way.width > 0),
      (bridge) => spreads.get(bridge),
      this.towers(bridges, scope),
      this.water(scope),
      (bridge) => courses.get(bridge),
    );
  }

  /** Tunnels above the ground, through a building. */
  private passages(scope: Scope): Road[] {
    const cut = this.cutter(scope);
    return this.query(scope, PASSAGE_FILTER).flatMap((feature) => {
      const kind = Number(feature.properties?.layer ?? 0) > 0 ? kindOf(feature.properties, ALL_KINDS) : undefined;
      return kind ? cut(feature).map(({ points }) => ({ points, width: 0, family: familyOf(kind) })) : [];
    });
  }

  /** The bridges without what the decks of landmarks carry, and with the heights of the decks where they join them. */
  private besideLandmarks(all: BridgePiece[], lifted: Bridge[], rest: BridgePiece[], { map }: Scope): BridgePiece[] {
    const { kinds } = this.options;
    const exaggeration = map.getTerrain()?.exaggeration ?? 1;
    const meets = meetings(lifted);
    const height = (kind: BridgeKind, p: Point) => {
      const met = meets(kind, p);
      return met && met.base + met.camber / exaggeration;
    };
    return [...all.filter((piece) => !onModel(piece)), ...rest.filter(({ kind, properties }) => properties?.crossing === "bridge" && kinds.includes(kind))].map(
      (piece) => {
        const { kind, points } = piece;
        return { ...piece, meets: [height(kind, points[0]), height(kind, points[points.length - 1])] };
      },
    );
  }

  /** The stretches between towers seen so far, in mercator: the towers stay where they are when an end goes out of view. */
  private known: KnownRun[] = [];

  private towers(bridges: Bridge[], scope: Scope) {
    const all = (known: KnownRun[], to: (p: Point) => Point) => known.map((run): KnownRun => ({ ...run, ends: [to(run.ends[0]), to(run.ends[1])] }));
    const known = all(this.known, scope.fromMercator);
    const towers = placeTowers(bridges, known, this.water(scope));
    if (scope.loaded) this.known = all(known, scope.toMercator).slice(0, KNOWN_MAX);
    return towers;
  }

  /** The platforms on bridges, which are no bridges of their own. */
  private platforms: BridgePiece[] = [];

  /** The bridges that are only lines: all of them in tiles far enough from the camera, and on a map that shows a larger area. */
  private fromAfar(scope: Scope, near = this.near): BridgePiece[] {
    const { kinds, tileZoom } = this.options;
    const long = longKinds(kinds);
    const cut = this.cutter(scope, long.length ? (ofKinds(long) as unknown as FilterSpecification) : undefined);
    return this.query(scope, bridgeFilter(kinds, tileZoom), undefined, true).flatMap((feature) => {
      const kind = kindOf(feature.properties, kinds);
      const look = this.lookOf(feature);
      if (!kind || (near && hasDeck(kind, look.tileZoom, tileZoom))) return [];
      return cut(feature).map((piece): BridgePiece => ({ ...piece, ...look, kind, bare: true, ramp: feature.properties?.ramp === 1 }));
    });
  }

  protected pieces(scope: Scope): BridgePiece[] {
    const { kinds, tileZoom } = this.options;
    this.near = scope.map.getZoom() >= tileZoom;
    if (!this.near) {
      this.flagged = this.platforms = [];
      return this.fromAfar(scope);
    }
    this.step = Math.round(scope.map.getZoom() * 2) / 2;
    this.flagged = this.onLandmarks(scope);
    const cut = this.cutter(scope);
    const areaAt = this.structureAreas(scope);
    const collect = (filter: FilterSpecification, wanted?: (points: Point[]) => boolean) =>
      this.query(scope, filter).flatMap((feature): BridgePiece[] => {
        const { properties } = feature;
        const kind = kindOf(properties, kinds);
        const structure = structureOf(properties);
        return kind
          ? cut(feature, wanted).map((piece) => ({
              ...piece,
              kind,
              // `viaduct` says little of how it is built, the outline may know more.
              structure: (structure && structure !== "viaduct" ? structure : areaAt(piece.points, Number(properties?.layer ?? 0))) ?? structure,
              ramp: properties?.ramp === 1,
              layer: Number(properties?.layer ?? 0),
              ...this.lookOf(feature),
            }))
          : [];
      });
    const pieces = collect(deckFilter(kinds, tileZoom));
    this.platforms = kinds.includes("path")
      ? this.query(scope, PLATFORM_FILTER).flatMap((feature) =>
          cut(feature).map((piece): BridgePiece => ({ ...piece, kind: "path", layer: Number(feature.properties?.layer ?? 0), ...this.lookOf(feature) })),
        )
      : [];
    // The stairs up to a path's bridge are not part of it in the data.
    if (kinds.includes("path") && kinds.includes("steps")) {
      const ends = new Grid<Point>(SNAP_M);
      const between = new Grid<Point>(SNAP_M);
      for (const { kind, points } of pieces) if (kind === "path") points.forEach((p, i) => (i && i < points.length - 1 ? between : ends).add(...p, p));
      const isAt = (points: Grid<Point>, p: Point, within: number) => points.near(...p).some((e) => Math.hypot(e[0] - p[0], e[1] - p[1]) < within);
      const meets = ([first, last]: Point[], points: Grid<Point>, within: number) => +isAt(points, first, within) + +isAt(points, last, within);
      pieces.push(
        ...collect(STAIRS_FILTER, (points) => {
          const feet = [points[0], points[points.length - 1]];
          const atEnds = meets(feet, ends, SNAP_M);
          // Between the ends only where the two share a point: other stairs pass below.
          return atEnds === 1 || (!atEnds && meets(feet, between, SHARED_M) === 1);
        }),
      );
    }
    return [...pieces, ...this.fromAfar(scope)];
  }

  /** The outlines around a point. */
  private outlines(scope: Scope): OutlinesAt {
    const { kinds, tileZoom } = this.options;
    const areas = new Grid<{ id: string | number; layer?: number; has: (p: Point) => boolean }>(OUTLINE_CELL);
    if (kinds.length)
      for (const { id, geometry, properties } of this.query(scope, bridgeAreaFilter(tileZoom) as never)) {
        // The parts of an outline in several tiles are one by their id.
        if (id === undefined) continue;
        const polygons: number[][][][] = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.type === "MultiPolygon" ? geometry.coordinates : [];
        for (const rings of polygons) {
          const area = { id, layer: properties?.layer as number | undefined, ...areaOf(rings.map((ring) => ring.map(scope.toLocal))) };
          const [x0, y0, x1, y1] = area.box;
          for (let x = x0; x < x1 + OUTLINE_CELL; x += OUTLINE_CELL)
            for (let y = y0; y < y1 + OUTLINE_CELL; y += OUTLINE_CELL) areas.add(Math.min(x, x1), Math.min(y, y1), area);
        }
      }
    const none: (string | number)[] = [];
    return (x, y, layer) => {
      let found = none;
      const p: Point = [x, y];
      for (const area of areas.near(x, y))
        if (levelOf(area.layer ?? layer) === levelOf(layer) && !found.includes(area.id) && area.has(p)) found = [...found, area.id];
      return found;
    };
  }

  /** How a way is built after the outline of its bridge, if most of it lies in one that tells. */
  private structureAreas(scope: Scope): (points: Point[], layer: number) => BridgeStructure | undefined {
    const areas = this.query(scope, STRUCTURE_AREA_FILTER).flatMap(({ geometry, properties }) => {
      const structure = structureOf(properties);
      const polygons: number[][][][] = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.type === "MultiPolygon" ? geometry.coordinates : [];
      return structure
        ? polygons.map((rings) => ({ structure, layer: properties?.layer as number | undefined, ...areaOf(rings.map((ring) => ring.map(scope.toLocal))) }))
        : [];
    });
    return (points, layer) => {
      if (!areas.length) return undefined;
      const probes = [0.2, 0.5, 0.8].map((t) => along(points, t));
      const found = probes.map((p) => areas.find((area) => (area.layer ?? layer) === layer && area.has(p))?.structure);
      return found.find((s, i) => s && found.indexOf(s) !== i);
    };
  }
}

/** The point at this share of a line's length. */
function along(points: Point[], share: number): Point {
  const lengths = points.map((p, i) => (i ? Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) : 0));
  let rest = lengths.reduce((sum, l) => sum + l, 0) * share;
  let i = 1;
  while (i < points.length - 1 && rest > lengths[i]) rest -= lengths[i++];
  const [a, b] = [points[i - 1], points[i]];
  const t = Math.min(1, rest / (lengths[i] || 1));
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}
