import { Grid, SNAP_M } from "../bridges/network";
import type { Ground, Point } from "../bridges/types";
import { LIFT_PROFILES, type LiftKind, type LiftPiece, type LiftProfile } from "./types";

/** The terrain under a lift is looked at every this many metres. */
const STEP_M = 15;
/** ... of one that is only a line this many times as far as the points of its tiles are off: about half a cell of the terrain drawn there. */
const STEP_COARSE = 5;
/** Over water the ropes reach this far (m) without a pylon, whatever the kind. */
const OVER_WATER_M = 1000;
/** Lines that go on at a tile's edge deviate less than this (1 - cosine). */
const STRAIGHT = 1e-3;
/** ... in coarser tiles, whose points are a little off, less than this. */
const STRAIGHT_COARSE = 0.02;
/** A pylon gets at most this many times as high as usual to bring the ropes over a crest. */
const TALLEST = 1.8;

/** Where the ropes are held: at a station or on a pylon. */
export interface Support {
  x: number;
  y: number;
  /** Distance from the start of the lift. */
  at: number;
  ground: number;
  /** Of the ropes above the ground. */
  height: number;
  station: boolean;
}

export interface Lift {
  kind: LiftKind;
  length: number;
  supports: Support[];
  /** Whether both ends have loaded. */
  whole: boolean;
  /** All of it is in coarser tiles only: no more than a line. How far off (m) their points are. */
  coarse?: number;
}

interface Line {
  points: Point[];
  open: [boolean, boolean];
  /** Whether the ends were cut at the edge of a tile. */
  cut: [boolean, boolean];
  /** Of its coarsest piece, and whether all are coarse. */
  coarse: number;
  far: boolean;
}

const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const lengthOf = (points: Point[]) => points.reduce((sum, p, i) => (i ? sum + distance(points[i - 1], p) : 0), 0);

/** Joins the pieces that tiles cut. Lifts that only share a station stay apart. */
function join(pieces: LiftPiece[]): Line[] {
  const lines: (Line | undefined)[] = pieces
    .filter((p) => lengthOf(p.points) > 0.5)
    .map(({ points, open = [false, false], cut = [false, false], coarse }) => ({ points, open, cut, coarse: coarse ?? 0, far: coarse !== undefined }));
  const ends = new Grid<{ line: number; end: 0 | 1; p: Point }>(lines.reduce((most, line) => Math.max(most, line!.coarse), SNAP_M * 2));
  lines.forEach((line, i) => {
    for (const end of [0, 1] as const) {
      const p = line!.points[end ? line!.points.length - 1 : 0];
      ends.add(p[0], p[1], { line: i, end, p });
    }
  });
  /** Where a line went that was joined to another one. */
  const into = lines.map((_, i) => i);
  const find = (i: number): number => (into[i] === i ? i : (into[i] = find(into[i])));
  const outward = (points: Point[]): Point => {
    const [a, b] = [points[points.length - 2], points[points.length - 1]];
    const d = distance(a, b) || 1;
    return [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
  };
  pieces.forEach((_, i) => {
    for (const side of [0, 1] as const) {
      const own = lines[find(i)];
      if (!own) continue;
      const p = own.points[side ? own.points.length - 1 : 0];
      for (const { line, p: q } of ends.near(p[0], p[1])) {
        const [i0, j0] = [find(i), find(line)];
        const other = lines[j0];
        if (i0 === j0 || !other) continue;
        const coarse = Math.max(own.coarse, other.coarse);
        const snap = Math.max(SNAP_M, coarse);
        if (distance(p, q) > snap) continue;
        const atStart = distance(other.points[0], p) < snap;
        if (!atStart && distance(other.points[other.points.length - 1], p) > snap) continue; // joined there already
        // Where the points are off by more, two lifts that share a station could pass for one.
        if (coarse && !(own.cut[side] && other.cut[atStart ? 0 : 1])) continue;
        const flip = (line: Line): Line => ({
          ...line,
          points: [...line.points].reverse(),
          open: [line.open[1], line.open[0]],
          cut: [line.cut[1], line.cut[0]],
        });
        const head = side ? own : flip(own);
        const tail = atStart ? other : flip(other);
        const [u, v] = [outward(head.points), outward([...tail.points].slice(0, 2).reverse())];
        if (1 + (u[0] * v[0] + u[1] * v[1]) > (coarse ? STRAIGHT_COARSE : STRAIGHT)) continue;
        // The point at the tile's edge is none of the lift's own.
        lines[i0] = {
          points: [...head.points.slice(0, -1), ...tail.points.slice(1)],
          open: [head.open[0], tail.open[1]],
          cut: [head.cut[0], tail.cut[1]],
          coarse,
          far: own.far && other.far,
        };
        lines[j0] = undefined;
        into[j0] = i0;
        break;
      }
    }
  });
  return lines.filter((line): line is Line => !!line);
}

/**
 * The places of the pylons along one line, which the tiles do not have: each as far from the one before as the terrain
 * lets the ropes pass, so they stand on the crests and stay out of the valleys.
 */
function supportsOf(
  { points, open }: Pick<Line, "points" | "open">,
  profile: LiftProfile,
  ground: Ground,
  isWater: (p: Point) => boolean,
  step: number,
): Support[] {
  const samples: (Support & { wet: boolean })[] = [];
  let start = 0;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const d = distance(a, b);
    const n = Math.max(1, Math.ceil(d / step));
    for (let k = i > 1 ? 1 : 0; k <= n; k++) {
      const [x, y] = [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
      // A bend is a station on the way.
      const station = (k === 0 && !open[0]) || (k === n && (i < points.length - 1 || !open[1]));
      const h = ground(x, y);
      if (h === undefined) continue;
      samples.push({ x, y, at: start + (d * k) / n, ground: h, height: station ? profile.station : profile.height, station, wet: !station && isWater([x, y]) });
    }
    start += d;
  }
  if (samples.length < 2) return [];

  const { span, sag, clearance } = profile;
  /** How much the ropes between two samples lack to the clearance at worst, and where. */
  const lack = (from: Support, to: Support, i: number, j: number) => {
    const length = to.at - from.at;
    let [most, where] = [0, i];
    for (let k = i + 1; k < j; k++) {
      const s = samples[k];
      const t = (s.at - from.at) / length;
      const rope = (from.ground + from.height) * (1 - t) + (to.ground + to.height) * t - 4 * sag * length * t * (1 - t);
      // Close to a station the ropes come down.
      const near = Math.min(from.station ? s.at - from.at : Infinity, to.station ? to.at - s.at : Infinity);
      const missing = s.ground + Math.min(clearance, profile.station * 0.6 + near * 0.05) - rope;
      if (missing > most) [most, where] = [missing, k];
    }
    return { most, where };
  };

  const last = samples.length - 1;
  const out = [samples[0]];
  let i = 0;
  while (i < last) {
    const from = out[out.length - 1];
    // Never past a station; and not so far that the rest is too short for a span.
    let stop = i + 1;
    while (stop < last && !samples[stop].station) stop++;
    const rest = samples[stop].at - from.at;
    let next: number | undefined;
    let nearest: number | undefined;
    let wet = false; // water within the usual reach
    for (let j = i + 1; j <= stop && samples[j].at - from.at <= span.max; j++) wet ||= samples[j].wet;
    const farthest = wet ? Math.max(span.max, OVER_WATER_M) : span.max;
    for (let j = stop; j > i; j--) {
      const length = samples[j].at - from.at;
      if (samples[j].wet || length > farthest || (j < stop && (length < span.min || rest - length < span.min / 2))) continue;
      nearest = j;
      // Past the water, no farther than to the first place on the other side.
      if (length > span.max && !samples[j - 1].wet) continue;
      if (lack(from, samples[j], i, j).most <= 0) {
        next = j;
        break;
      }
    }
    // The terrain is in the way however short the span: the nearest pylon then, as high as it takes.
    const j = next ?? nearest ?? Math.min(stop, i + Math.max(1, Math.round(span.min / step)));
    const support = { ...samples[j] };
    if (next === undefined && !support.station) {
      const { most, where } = lack(from, support, i, j);
      if (most > 0)
        support.height = Math.min(profile.height * TALLEST, support.height + (most * (support.at - from.at)) / Math.max(1, samples[where].at - from.at));
    }
    out.push(support);
    i = j;
  }
  return out;
}

/** The lifts from the lines of the loaded tiles. */
export function buildLifts(
  pieces: LiftPiece[],
  ground: Ground,
  isWater: (p: Point) => boolean = () => false,
  isKnown: (kind: LiftKind, line: Point[]) => boolean = () => false,
): Lift[] {
  return [...new Set(pieces.map((p) => p.kind))].flatMap((kind) =>
    join(pieces.filter((p) => p.kind === kind)).flatMap((line): Lift[] => {
      const whole = !line.open[0] && !line.open[1];
      if (!whole && isKnown(kind, line.points)) return [];
      // The same pylons whichever way the tiles hold the line.
      const [a, b] = [line.points[0], line.points[line.points.length - 1]];
      const turn = line.open[0] !== line.open[1] ? line.open[0] : a[0] > b[0];
      const step = line.far ? Math.max(STEP_M, line.coarse * STEP_COARSE) : STEP_M;
      const { points, open } = turn ? { points: [...line.points].reverse(), open: [line.open[1], line.open[0]] as [boolean, boolean] } : line;
      const supports = supportsOf({ points, open }, LIFT_PROFILES[kind], ground, isWater, step);
      const coarse = line.far ? line.coarse : undefined;
      return supports.length > 1 ? [{ kind, length: supports[supports.length - 1].at, supports, whole, ...(coarse && { coarse }) }] : [];
    }),
  );
}
