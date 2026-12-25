import { closest, crossing, distance, familyOf, Grid, SNAP_M, type Family } from "./network";
import type { BridgeKind, Point, Road } from "./types";

/** A bridge goes on past its ends by this share of its length, within these limits (m). */
const SHARE = 0.08;
const SHORTEST = 8;
export const LONGEST = 40;
/** Less room than this (m) before the next junction is not worth it. */
const LEAST = 3;
/** Ends this close (m), such as those of tracks and carriageways side by side, go on equally far. */
const ROW_M = 16;
/** The way that goes on turns by less than this at a joint (cosine). */
const AHEAD = 0.7;

/** An end of a bridge on the ground: `from` is the point before it on the bridge. */
export interface FreeEnd {
  at: Point;
  from: Point;
  kind: BridgeKind;
  /** Of the bridge. */
  length: number;
}

const unit = (a: Point, b: Point): Point => {
  const d = distance(a, b) || 1;
  return [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
};

/** Looks up the ways on the ground by place. */
function index(ways: Road[], ends: FreeEnd[]) {
  const reach = LONGEST + ROW_M;
  const close = new Grid<Point>(reach);
  for (const { at } of ends) close.add(...at, at);
  const cell = 24;
  const tips = new Grid<{ way: Road; atStart: boolean; p: Point }>(SNAP_M * 2);
  const segments = new Grid<{ way: Road; a: Point; b: Point }>(cell);
  for (const way of ways) {
    const { points } = way;
    let used = false;
    for (let i = 1; i < points.length; i++) {
      const [p, q] = [points[i - 1], points[i]];
      const n = Math.max(1, Math.ceil(distance(p, q) / (cell * 0.75)));
      const on = (k: number): Point => [p[0] + ((q[0] - p[0]) * k) / n, p[1] + ((q[1] - p[1]) * k) / n];
      for (let k = 0; k < n; k++) {
        const middle = on(k + 0.5);
        if (!close.near(...middle).length) continue;
        used = true;
        segments.add(...middle, { way, a: on(k), b: on(k + 1) });
      }
    }
    if (!used) continue;
    for (const atStart of [true, false]) {
      const p = points[atStart ? 0 : points.length - 1];
      tips.add(...p, { way, atStart, p });
    }
  }
  return { tips, segments };
}

/**
 * How each end goes on along the road, track or path that continues there, up to the next junction: the points after
 * the end, none where nothing continues. The deck then meets the terrain where it is level with the road, not at the edge
 * of what the bridge crosses, where the terrain already falls.
 */
export function approaches(ends: FreeEnd[], ways: Road[]): Point[][] {
  if (!ends.length || !ways.length) return ends.map(() => []);
  const { tips, segments } = index(ways, ends);

  /** The way ahead for at most `most` metres. */
  const walk = ({ at, from, kind }: FreeEnd, most: number): Point[] => {
    const family: Family = familyOf(kind);
    const line: Point[] = [at];
    const chain = new Set<Road>();
    let dir = unit(from, at);
    let length = 0;
    let width = 0;
    let isEnd = false;
    while (length < most) {
      const p = line[line.length - 1];
      const near = tips.near(...p).filter((t) => !chain.has(t.way) && t.way.family === family && distance(t.p, p) < SNAP_M);
      // The edge of a tile right at a joint leaves a scrap of the way with both of its ends here: on to what follows it.
      const scraps = near.filter((t, i) => near.findIndex(({ way }) => way === t.way) < i).map(({ way }) => way);
      for (const way of scraps) chain.add(way);
      const next = near.filter(({ way }) => !scraps.includes(way));
      // None: another bridge, a tunnel, a dead end or what has not loaded. More than one: a junction.
      if (next.length !== 1) {
        isEnd = true;
        break;
      }
      const [{ way, atStart }] = next;
      const points = atStart ? way.points : [...way.points].reverse();
      if (points.length < 2) break;
      const ahead = unit(points[0], points[1]);
      if (ahead[0] * dir[0] + ahead[1] * dir[1] < AHEAD) {
        isEnd = true;
        break;
      }
      chain.add(way);
      width = Math.max(width, way.width);
      for (let i = 1; i < points.length && length < most; i++) {
        const [a, b] = [line[line.length - 1], points[i]];
        const d = distance(a, b);
        if (d < 0.05) continue;
        const t = Math.min(1, (most - length) / d);
        line.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        length += d * t;
        dir = unit(a, b);
      }
    }
    // Whatever begins at the other side may come this way as well.
    let room = isEnd ? length / 2 : length;
    // Not over a road or track that crosses or joins.
    let start = 0;
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1], line[i]];
      const d = distance(a, b);
      for (const s of segments.near((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)) {
        if (chain.has(s.way) || s.way.family === "path") continue;
        const t = crossing(s.a, s.b, a, b);
        if (t !== undefined) room = Math.min(room, start + d * t - (width + s.way.width) / 2);
        for (const tip of [s.way.points[0], s.way.points[s.way.points.length - 1]]) {
          if (distance(tip, s.a) > 0.01 && distance(tip, s.b) > 0.01) continue;
          const hit = closest(tip, a, b);
          if (hit.d < SNAP_M) room = Math.min(room, start + d * hit.t - (width + s.way.width) / 2);
        }
      }
      start += d;
    }
    return cut(line, room);
  };

  const row = new Grid<number>(ROW_M);
  ends.forEach(({ at }, i) => row.add(...at, i));
  const besides = ends.map((end, i) => {
    const [ux, uy] = unit(end.from, end.at);
    return row.near(...end.at).filter((j) => {
      const other = ends[j];
      const [vx, vy] = unit(other.from, other.at);
      return j === i || (familyOf(other.kind) === familyOf(end.kind) && distance(other.at, end.at) < ROW_M && ux * vx + uy * vy > 0.95);
    });
  });
  const lines = ends.map((end, i) => walk(end, Math.min(LONGEST, Math.max(SHORTEST, SHARE * Math.max(...besides[i].map((j) => ends[j].length))))));
  const lengths = lines.map(lengthOf);
  return lines.map((line, i) => {
    const length = Math.min(...besides[i].map((j) => lengths[j]).filter((l) => l >= LEAST));
    return lengths[i] < LEAST ? [] : cut(line, length).slice(1);
  });
}

const lengthOf = (line: Point[]) => line.reduce((sum, p, i) => (i ? sum + distance(line[i - 1], p) : 0), 0);

/** The first `length` metres of a line. */
function cut(line: Point[], length: number): Point[] {
  const out = [line[0]];
  let left = length;
  for (let i = 1; i < line.length && left > 0.05; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const d = distance(a, b);
    const t = Math.min(1, left / d);
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    left -= d;
  }
  return out;
}
