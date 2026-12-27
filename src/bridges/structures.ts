import { familyOf, type Bridge, type Station } from "./network";
import type { BridgeStructure, Point } from "./types";

/** An untyped stretch no longer than this (m) between two alike is built like them. */
const GAP_M = 30;
/** A shorter stretch (m) is built like the one before it. */
const SHORT_M = 8;
/** Towers need a stretch of this length (m). */
const TOWERS_FROM_M = 25;
/** The main span of a suspension bridge: this share of its length, and no longer than this (m) in one that is longer than that. */
const MAIN_SPAN = 0.6;
const MAIN_SPAN_MAX_M = 600;
const LONG_SUSPENSION_M = 2000;
/** Water between these shares of the length gives the main span. */
const WATER_SHARE = [0.08, 0.7];
/** Water with no more land in it than this (m), such as a pier, is one. */
const LAND_M = 30;
/** The side spans, as a share of the main one. */
const SIDE_SPAN = 0.4;
/** A cable-stayed bridge up to this length (m) has one pylon, up to that one two, a longer one a pylon every so many m. */
const ONE_PYLON_M = 200;
const TWO_PYLONS_M = 1300;
const PYLON_EVERY_M = 350;

/** A stretch of a bridge, without its approaches, that is built in one way. */
export interface Run {
  from: number;
  to: number;
  structure?: BridgeStructure;
  /** Whether it goes on in a tile that has not loaded. */
  open: boolean;
}

/** The towers of a stretch and what hangs on them, in distances along the bridge. They may lie outside the part of it in view. */
export interface Towers {
  at: number[];
  /** Height above the deck. */
  height: number;
  /** From where to where the cables carry the deck. */
  zone: [from: number, to: number];
  /** How far the stays of a pylon reach to both sides; none on a suspension bridge. */
  reach?: number;
}

/** The stretches of a bridge between its approaches, each built in one way. */
export function runsOf({ stations, approach, length, open }: Bridge): Run[] {
  const [start, end] = [approach[0], length - approach[1]];
  const runs: Run[] = [];
  const add = (run: Run) => {
    const last = runs[runs.length - 1];
    if (last && last.structure === run.structure) last.to = run.to;
    else runs.push(run);
  };
  for (let i = 1; i < stations.length; i++) {
    const [from, to] = [Math.max(start, stations[i - 1].at), Math.min(end, stations[i].at)];
    if (to - from > 0.01) add({ from, to, structure: stations[i].structure, open: false });
  }
  if (!runs.length) return [{ from: start, to: end, open: false }];
  const all = runs.splice(0);
  all.forEach((run, i) => {
    const [before, after] = [all[i - 1], all[i + 1]];
    if (!run.structure && before?.structure && before.structure === after?.structure && run.to - run.from <= GAP_M)
      add({ ...run, structure: before.structure });
    else if (before && run.to - run.from < SHORT_M) add({ ...run, structure: runs[runs.length - 1].structure });
    else add({ ...run });
  });
  runs[0].open = open[0];
  runs[runs.length - 1].open ||= open[1];
  return runs;
}

/**
 * The towers of a suspension or cable-stayed bridge from `from` to `to`. Nobody maps where they stand: on the banks of
 * the `water` below, or where they would be on a usual bridge of that length.
 */
export function towersOf(structure: BridgeStructure | undefined, from: number, to: number, water?: [from: number, to: number]): Towers | undefined {
  const length = to - from;
  if (length < TOWERS_FROM_M) return undefined;
  const width = water ? water[1] - water[0] : 0;
  const banks = water && width >= length * WATER_SHARE[0] && width <= length * WATER_SHARE[1] && width <= MAIN_SPAN_MAX_M * 2 ? water : undefined;
  if (structure === "suspension") {
    const main = banks ? width : Math.min(length * MAIN_SPAN, length > LONG_SUSPENSION_M ? MAIN_SPAN_MAX_M : Infinity);
    const side = main * SIDE_SPAN;
    const at = banks ?? [(from + to - main) / 2, (from + to + main) / 2];
    return { at: [...at], height: Math.max(3.5, main / 9), zone: [Math.max(from, at[0] - side), Math.min(to, at[1] + side)] };
  }
  if (structure === "cable-stayed") {
    if (length < ONE_PYLON_M) return { at: [from + length * 0.4], height: Math.max(5, length * 0.27), zone: [from, to], reach: length * 0.57 };
    if (banks) {
      const reach = width * 0.48;
      return { at: [...banks], height: Math.max(6, reach * 0.42), zone: [Math.max(from, banks[0] - reach), Math.min(to, banks[1] + reach)], reach };
    }
    const n = length < TWO_PYLONS_M ? 2 : Math.round(length / PYLON_EVERY_M);
    const at = Array.from({ length: n }, (_, i) => from + (length * (i + 0.5)) / n);
    const reach = (length / n) * 0.48;
    return { at, height: Math.max(6, reach * 0.42), zone: [at[0] - reach, at[n - 1] + reach], reach };
  }
  return undefined;
}

/** A stretch between towers seen before: its ends in any plane, and whether it is known where its towers belong. */
export interface KnownRun {
  structure: BridgeStructure;
  ends: [Point, Point];
  /** The water below, from its start. */
  water?: [from: number, to: number];
  whole: boolean;
}
/** Beside the line between the ends of a known stretch, or beyond them (m, and as a share of its length), it is still the same bridge. */
const SAME_M = 12;
const SAME_SHARE = 0.05;
/** From this length (m) on a stretch gets towers while an end of it is out of view: where they would be if it ended there. */
const GUESS_FROM_M = 150;

/**
 * The towers of all bridges. Decks side by side have them in the same places, and they stay there when an end goes out of
 * view: `known` holds what was seen before, and takes what is new.
 */
export function placeTowers(
  bridges: Bridge[],
  known: KnownRun[] = [],
  isWater: (p: Point) => boolean = () => false,
): (bridge: Bridge, run: Run) => Towers | undefined {
  const found = new Map<Bridge, Map<number, Towers | undefined>>();
  const todo = bridges.flatMap((bridge) =>
    runsOf(bridge).flatMap(({ structure, from, to, open }) =>
      structure === "suspension" || structure === "cable-stayed"
        ? [{ bridge, structure, from, to, whole: !open, ends: [placeAt(bridge, from), placeAt(bridge, to)] as [Point, Point] }]
        : [],
    ),
  );
  const waters = new Map(
    todo.map((run) => {
      const water = waterBelow(run.bridge, run.from, run.to, isWater);
      // Both banks in view tell as much as both ends.
      if (water && water[0] > 0 && water[1] < run.to - run.from) run.whole = true;
      return [run, water];
    }),
  );
  todo.sort((a, b) => +b.whole - +a.whole || +a.bridge.carried - +b.bridge.carried || b.to - b.from - (a.to - a.from));
  for (const run of todo) {
    const { bridge, structure, from, to, whole, ends } = run;
    let match = known.find((other) => other.structure === structure && other.whole && holds(other.ends, ends));
    if (!match && !whole) match = known.find((other) => other.structure === structure && holds(ends, [middleOf(other.ends), middleOf(other.ends)]));
    if (!match) {
      if (!whole && to - from < GUESS_FROM_M) continue;
      // What was a guess gives way.
      if (whole) for (let i = known.length - 1; i >= 0; i--) if (!known[i].whole && holds(ends, known[i].ends)) known.splice(i, 1);
      match = { structure, ends, water: waters.get(run), whole };
      known.unshift(match);
    }
    if (!found.has(bridge)) found.set(bridge, new Map());
    found.get(bridge)!.set(from, match.ends === ends ? towersOf(structure, from, to, waterOn(match, 1, from)) : towersFrom(match, from, ends));
  }
  return (bridge, run) => found.get(bridge)?.get(run.from);
}

const waterOn = ({ water, ends: [p, q] }: KnownRun, way: 1 | -1, start: number): [number, number] | undefined => {
  if (!water) return undefined;
  const length = distance(p, q);
  return way > 0 ? [start + water[0], start + water[1]] : [start + length - water[1], start + length - water[0]];
};
/** The towers of a known stretch in the distances along a bridge that is at `from` in the first of `ends`. */
function towersFrom(known: KnownRun, from: number, ends: [Point, Point]): Towers | undefined {
  const [p, q] = known.ends;
  const length = distance(p, q);
  const [s, e] = ends.map((c) => project(c, p, q).along);
  const way = e > s ? 1 : -1;
  const start = from - (way > 0 ? s : length - s);
  return towersOf(known.structure, start, start + length, waterOn(known, way, start));
}

/** The widest water below a stretch, from its start. */
function waterBelow(bridge: Bridge, from: number, to: number, isWater: (p: Point) => boolean): [number, number] | undefined {
  const n = Math.max(8, Math.min(120, Math.round((to - from) / 10)));
  const at = (i: number) => ((to - from) * i) / n;
  const found: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    if (!isWater(placeAt(bridge, from + at(i)))) continue;
    const last = found[found.length - 1];
    if (last && at(i) - last[1] <= Math.max(LAND_M, at(1) * 1.5)) last[1] = at(i);
    else found.push([at(i), at(i)]);
  }
  return found.sort((a, b) => b[1] - b[0] - (a[1] - a[0]))[0];
}

const middleOf = ([p, q]: [Point, Point]): Point => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
const distance = (p: Point, q: Point) => Math.hypot(q[0] - p[0], q[1] - p[1]);
function project([x, y]: Point, p: Point, q: Point): { along: number; aside: number } {
  const length = distance(p, q) || 1;
  const [ux, uy] = [(q[0] - p[0]) / length, (q[1] - p[1]) / length];
  return { along: (x - p[0]) * ux + (y - p[1]) * uy, aside: Math.abs((y - p[1]) * ux - (x - p[0]) * uy) };
}
/** Whether two points lie on a stretch of a bridge, or beside it. */
function holds([p, q]: [Point, Point], points: [Point, Point]): boolean {
  const length = distance(p, q);
  const near = SAME_M + length * SAME_SHARE;
  return points.every((c) => {
    const { along, aside } = project(c, p, q);
    return aside < near && along > -near && along < length + near;
  });
}

function placeAt({ stations }: Bridge, at: number): Point {
  let i = 1;
  while (i < stations.length - 1 && stations[i].at < at) i++;
  const [a, b] = [stations[i - 1], stations[i]];
  const t = Math.max(0, Math.min(1, (at - a.at) / (b.at - a.at || 1)));
  return [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t];
}

/** A rope bridge hangs through by this share of its length, and by this share of its height at most. */
const SAG = 0.05;
const SAG_OF_HEIGHT = 0.4;
/** A humpback bridge rises by this share of its length, up to so much (m). */
const HUMP = 0.08;
const HUMP_MOST_M = 2.5;
/** A floating bridge lies this high above the water (m), and comes down to it from its ends like this (m per m). */
const AFLOAT_M = 2.5;
const AFLOAT_GRADE = 0.05;

/** Bends the decks of rope bridges down and those of humpback bridges up, and lets floating ones down to the water. */
export function shapeRuns(bridge: Bridge) {
  if (bridge.carried || bridge.stations.every((s) => !s.structure)) return;
  runsOf(bridge).forEach(({ from, to, structure }, r, all) => {
    if (structure === "floating") {
      for (const s of bridge.stations) {
        if (s.at < from || s.at > to) continue;
        const away = Math.min(r === 0 && bridge.open[0] ? Infinity : s.at - from, r === all.length - 1 && bridge.open[1] ? Infinity : to - s.at);
        s.base = Math.min(s.base, Math.max(s.ground + AFLOAT_M, s.base - away * AFLOAT_GRADE));
      }
      return;
    }
    if (structure !== "simple-suspension" && structure !== "humpback") return;
    const length = to - from;
    const inside = bridge.stations.filter((s) => s.at > from && s.at < to);
    const height = (s: Station) => s.base + s.camber - s.ground;
    const middle = inside[inside.length >> 1];
    if (!middle) return;
    const most =
      structure === "humpback"
        ? familyOf(bridge.kind) === "track"
          ? 0
          : Math.min(HUMP_MOST_M, length * HUMP)
        : -Math.min(length * SAG, Math.max(0, height(middle) * SAG_OF_HEIGHT));
    for (const s of inside) {
      const t = (s.at - from) / length;
      // A hump goes over into the road without an edge, a rope hangs from its ends.
      s.camber += most * (most > 0 ? Math.sin(Math.PI * t) ** 2 : 4 * t * (1 - t));
    }
  });
}
