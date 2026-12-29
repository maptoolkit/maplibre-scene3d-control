import { finish, type Steps } from "../mesh";
import { closest, crossing, Grid, type Bridge, type Station } from "./network";
import { typeOf, type Point } from "./types";

/** A line of the tiles that carries symbols: a road with its arrows, a street's name, a route's shield. */
export interface LabelLine {
  points: Point[];
  properties: Record<string, unknown>;
  sourceLayer: string;
  /** Whether it has a name to write along it, and whether symbols that need no room along it: arrows, shields. */
  name: boolean;
  symbols: boolean;
}

/** Properties of the features of {@link deckLabels} beside those of the tiles. */
export const LABEL_HEIGHT = "scene3d_height";
/** The zoom from which on there is room for the symbol. */
export const LABEL_ZOOM = "scene3d_zoom";
/** The source layer a symbol comes from; {@link BLOCKER} for what only takes up room. */
export const LABEL_SOURCE = "scene3d_source";
export const BLOCKER = "blocker";
/** `name` or `icon`: places for what is written along the line, and for shields and arrows. */
export const LABEL_KIND = "scene3d_kind";

/** The label lines have the course of their road; tiles round it a little (m). */
const ON_LINE_M = 2.5;
/** How parallel (cosine): a road that crosses below is none of the deck's. */
const ALONG = 0.9;
/** From this zoom on the symbols of a deck are as close as they get. */
export const DENSEST_ZOOM = 18;
/** Distance (px) between two symbols of a line; a layer with another `symbol-spacing` starts at other zooms. */
export const SPACING_PX = 300;
/** The symbol in the middle may take this much (m) to each side. */
const MIDDLE_REACH_M = 400;
/** Where on a stretch arrows and shields start, and how much (m) of the line they need for their direction. */
const ICON_AT = 0.3;
export const ICON_REACH_M = 8;
/** Distance (px) between two blockers. */
const BLOCKER_PX = 20;
/** A deck lower than this (m) leaves the labels on the ground: they lie on it as good as right. */
const BLOCKED_ABOVE_M = 2.5;
/** A deck covers another one that is this much (m) lower. */
const COVERED_M = 1;
/** So far (m) to both sides of a symbol nothing is to cover the deck, and in these steps it moves aside, up to half the way to the next one. */
const CLEAR_M = 16;
const ASIDE_M = 12;
/** How often (m) one looks for that. */
const PROBE_M = 4;
/** Bridges in one step. */
const AT_ONCE = 64;
/** A street's name gives way to a deck across it as soon as that is so wide (px). */
const ACROSS_PX = 8;
/** Symbols lie this far (m) above the deck. */
export const ABOVE_DECK_M = 0.1;

/** Size of a pixel (m) at the equator at zoom 0. */
const EQUATOR_PX = 40075016.686 / 512;

/** How long (m) so many pixels are at a latitude. */
export const metresOf = (px: number, zoom: number, lat: number) => (px * EQUATOR_PX * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;

/** How often an integer can be halved. */
export const halvings = (n: number) => 31 - Math.clz32(n & -n);

/** GeoJSON. */
export interface DeckLabels {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    properties: Record<string, unknown>;
    geometry: { type: "LineString"; coordinates: number[][] } | { type: "Point"; coordinates: number[] };
  }[];
}

interface Stretch {
  line: LabelLine;
  /** Whether the line runs from the bridge's end to its start. */
  reversed: boolean;
  from: number;
  to: number;
}

/** Stretches of label lines; equal lines have the same key. */
export type LabelSegments = Grid<{ a: Point; b: Point; line: LabelLine; key: number }>;

/**
 * Where on the course of a road, given by its stations and `type`, which lines run along it, `onLine` metres beside it at
 * most. Equal lines one behind the other are one, up to `gap` stations apart. `across` gets where the name of another one crosses it.
 */
export function stretches<S extends { x: number; y: number }>(
  stations: S[],
  type: string,
  segments: LabelSegments,
  across?: (from: S, to: S, t: number) => void,
  onLine = ON_LINE_M,
  gap = 1,
): Stretch[] {
  const open = new Map<number, Stretch>();
  const out: Stretch[] = [];
  for (let i = 1; i < stations.length; i++) {
    const [s, e] = [stations[i - 1], stations[i]];
    const [dx, dy] = [e.x - s.x, e.y - s.y];
    const d = Math.hypot(dx, dy);
    if (!d) continue;
    const [p, q]: Point[] = [
      [s.x, s.y],
      [e.x, e.y],
    ];
    const middle: Point = [(s.x + e.x) / 2, (s.y + e.y) / 2];
    for (const { a, b, line, key } of segments.near(...middle)) {
      const own = line.properties.type;
      // Routes have no type and run on roads and paths alike.
      const isOwn = own === undefined || own === type;
      // The cheap question first: hardly any crosses here.
      const t = across && line.name ? crossing(a, b, p, q) : undefined;
      if (!isOwn && t === undefined) continue;
      const cos = ((b[0] - a[0]) * dx + (b[1] - a[1]) * dy) / (d * Math.hypot(b[0] - a[0], b[1] - a[1]) || 1);
      if (Math.abs(cos) < ALONG) {
        if (t !== undefined && (t < 1 || i === stations.length - 1)) across!(s, e, t);
        continue;
      }
      if (!isOwn || closest(middle, a, b).d > onLine) continue;
      const id = key * 2 + +(cos < 0);
      const last = open.get(id);
      if (last && last.to >= i - gap) last.to = i;
      else {
        const stretch = { line, reversed: cos < 0, from: i - 1, to: i };
        open.set(id, stretch);
        out.push(stretch);
      }
    }
  }
  return out;
}

export interface LabelScope {
  toLngLat: (p: Point) => { lng: number; lat: number };
  exaggeration: number;
  /** Latitude, for the size of a pixel. */
  lat: number;
}

/**
 * The symbols of roads for their bridges' decks: a line for each place where one goes, with the symbol in its middle and
 * the deck's height there. And blockers along the decks and the ground below, points that take up room so that the
 * symbols the style puts there give way: a name's line in the tiles does not end at a bridge.
 */
export function deckLabels(...input: Parameters<typeof deckLabelSteps>): DeckLabels {
  return finish(deckLabelSteps(...input));
}

/** {@link deckLabels} in steps. */
export function* deckLabelSteps(bridges: Bridge[], lines: LabelLine[], { toLngLat, exaggeration, lat }: LabelScope): Steps<DeckLabels> {
  const features: DeckLabels["features"] = [];
  const metres = (px: number, zoom: number) => metresOf(px, zoom, lat);
  const lngLat = (p: Point) => {
    const { lng, lat } = toLngLat(p);
    return [lng, lat];
  };
  const step = metres(SPACING_PX, DENSEST_ZOOM);

  const segments: LabelSegments = new Grid(24);
  /** Equal lines have the same number. */
  const keys = new Map<string, number>();
  for (const line of lines) {
    const text = line.sourceLayer + JSON.stringify(line.properties);
    const key = keys.get(text) ?? keys.size;
    keys.set(text, key);
    for (let i = 1; i < line.points.length; i++) {
      const [a, b] = [line.points[i - 1], line.points[i]];
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 24));
      for (let k = 0; k < n; k++) {
        const [t, u] = [k / n, (k + 1) / n];
        const at = (f: number): Point => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
        const [p, q] = [at(t), at(u)];
        segments.add((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, { a: p, b: q, line, key });
      }
    }
  }

  const block = (p: Point, height: number, zoom: number) =>
    features.push({
      type: "Feature",
      properties: { [LABEL_SOURCE]: BLOCKER, [LABEL_HEIGHT]: Math.round(height * 10) / 10, [LABEL_ZOOM]: zoom },
      geometry: { type: "Point", coordinates: lngLat(p) },
    });

  const decks = new Grid<{ bridge: Bridge; i: number }>(24);
  for (const bridge of bridges)
    for (let i = 1; i < bridge.stations.length; i++) {
      const [a, b] = [bridge.stations[i - 1], bridge.stations[i]];
      decks.add((a.x + b.x) / 2, (a.y + b.y) / 2, { bridge, i });
    }
  /** Whether another deck lies over this point of one. */
  const isCovered = (own: Bridge, p: Point, height: number) =>
    decks.near(...p).some(({ bridge: { stations, width }, i }) => {
      const [a, b] = [stations[i - 1], stations[i]];
      // The cheap question first: most are not higher.
      if (stations === own.stations || Math.max(a.base + a.camber, b.base + b.camber) < height + COVERED_M) return false;
      const { t, d } = closest(p, [a.x, a.y], [b.x, b.y]);
      return d < width / 2 + 0.5 && a.base + a.camber + (b.base + b.camber - a.base - a.camber) * t > height + COVERED_M;
    });

  for (const [n, bridge] of bridges.entries()) {
    if (n % AT_ONCE === 0) yield;
    const { stations } = bridge;
    /** The point of the deck this far from its start; the places asked for are mostly close to the last one. */
    let i = 1;
    const deck = (at: number) => {
      while (i > 1 && stations[i - 1].at >= at) i--;
      while (i < stations.length - 1 && stations[i].at < at) i++;
      const [a, b] = [stations[i - 1], stations[i]];
      const t = Math.min(1, Math.max(0, (at - a.at) / (b.at - a.at || 1)));
      const mix = (x: number, y: number) => x + (y - x) * t;
      return {
        p: [mix(a.x, b.x), mix(a.y, b.y)] as Point,
        level: mix(a.base + a.camber, b.base + b.camber),
        height: mix(a.base, b.base) * exaggeration + mix(a.camber, b.camber),
        ground: mix(a.ground, b.ground) * exaggeration,
      };
    };
    const between = (from: number, to: number): Point[] => [
      deck(from).p,
      ...stations.filter((s) => s.at > from + 0.5 && s.at < to - 0.5).map((s): Point => [s.x, s.y]),
      deck(to).p,
    ];
    /** Every few metres along the bridge, whether another deck covers it. */
    const covered: (boolean | undefined)[] = [];
    const isFree = (at: number, reach: number) => {
      for (let k = Math.ceil((at - reach) / PROBE_M); k * PROBE_M <= at + reach; k++) {
        if (covered[k] === undefined) {
          const { p, level } = deck(k * PROBE_M);
          covered[k] = isCovered(bridge, p, level);
        }
        if (covered[k]) return false;
      }
      return true;
    };
    // The name of a street on the ground, also where the deck is too low for the blockers along it.
    const blockName = (s: Station, e: Station, t: number) => {
      const zoom = Math.ceil(Math.log2(metres(ACROSS_PX, 0) / bridge.width));
      const height = (s.ground + (e.ground - s.ground) * t) * exaggeration;
      block([s.x + (e.x - s.x) * t, s.y + (e.y - s.y) * t], height, Math.min(DENSEST_ZOOM, Math.max(1, zoom)));
    };
    let labelled = false;
    for (const { line, reversed, from, to } of stretches(stations, typeOf(bridge.kind), segments, blockName)) {
      labelled = true;
      const [start, end] = [stations[from].at, stations[to].at];
      const add = (what: string, at: number, reach: number, zoom: number) => {
        const points = between(Math.max(start, at - reach), Math.min(end, at + reach));
        features.push({
          type: "Feature",
          properties: {
            ...line.properties,
            [LABEL_SOURCE]: line.sourceLayer,
            [LABEL_KIND]: what,
            [LABEL_HEIGHT]: Math.round((deck(at).height + ABOVE_DECK_M) * 10) / 10,
            [LABEL_ZOOM]: zoom,
          },
          geometry: { type: "LineString", coordinates: (reversed ? points.reverse() : points).map(lngLat) },
        });
      };
      /** The place closest to this one that no other deck covers. */
      const clear = (at: number) => {
        for (let k = 0; k * ASIDE_M < step / 2; k++)
          for (const place of k ? [at + k * ASIDE_M, at - k * ASIDE_M] : [at])
            if (place >= start && place <= end && isFree(place, Math.min(CLEAR_M, place - start, end - place))) return place;
        return undefined;
      };
      /** In the middle and then at every step to both sides, the more the closer the map. */
      const spread = (what: string, middle: number, first: number, reachOf: (level: number, room: number) => number) => {
        for (let k = -Math.floor((middle - start) / step); middle + k * step <= end; k++) {
          const level = k ? halvings(Math.abs(k)) : 0;
          const at = clear(middle + k * step);
          if (at === undefined) continue;
          const reach = reachOf(k ? level : Infinity, Math.min(at - start, end - at));
          if (reach >= 1) add(what, at, reach, k ? Math.max(first, DENSEST_ZOOM - level) : first);
        }
      };
      const length = end - start;
      // Arrows and shields only where the bridge is long enough for one, and aside from the names in the middle.
      const roomy = Math.max(0, Math.ceil(DENSEST_ZOOM - Math.log2(length / (step / 2))));
      if (line.symbols) spread("icon", start + length * ICON_AT, roomy, (_, room) => Math.min(room, ICON_REACH_M));
      if (line.name) spread("name", start + length / 2, 0, (level, room) => Math.min(room, level === Infinity ? MIDDLE_REACH_M : step * 2 ** level));
    }
    if (!labelled) continue;
    const gap = metres(BLOCKER_PX, DENSEST_ZOOM - 1);
    for (let k = 1; k * gap < bridge.length; k++) {
      const { p, height, ground } = deck(k * gap);
      if (height - ground < BLOCKED_ABOVE_M) continue;
      for (const h of [height, ground]) block(p, h, DENSEST_ZOOM - 1 - halvings(k));
    }
  }
  return { type: "FeatureCollection", features };
}
