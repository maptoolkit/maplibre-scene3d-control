import { closest, crossing, distance, familyOf, Grid, lengthOf, SNAP_M, type Family } from "./network";
import { kindOf, type BridgeKind, type Ground, type Point, type Road } from "./types";

/** A bridge goes on past its ends by this share of its length, within these limits (m). */
const SHARE = 0.08;
const SHORTEST = 8;
const LONGEST = 40;
/** The way ahead is looked at for this far (m). */
export const SIGHT = 64;
/** ... and this far where the end lies in the wall of a gorge, which the terrain model can make this wide. */
const GORGE_SIGHT = 140;
/** Ways that share a point of the data are this close (m) in the tiles, which round it. */
const SAME_M = 0.25;
/** Less room than this (m) before the next junction is not worth it. */
const LEAST = 3;
/** Ends this close (m), such as those of tracks and carriageways side by side, go on equally far. */
const ROW_M = 16;
/** The way that goes on turns by less than this at a joint (cosine), and at a junction by less than that. */
const AHEAD = 0.7;
const STRAIGHT_ON = 0.9;

/** Ways this parallel (cosine) run side by side. */
const BESIDE = 0.98;

/** Distance (m) between the heights read along the way. */
const STEP = 2;
/** At the top of a bank the way climbs no more than this (m per m). */
const LEVEL = 0.03;
/** The climb is measured over this length (m), the one farther on over the length behind it. */
const NEAR = 8;
const FAR = 24;
/** A bank is looked for this far (m), if one can see farther than that. */
const REACH = LONGEST + FAR / 2;
/** Over a road that crosses or joins it goes on only up a bank higher (m) or steeper (m per m) than this. */
const KERB = 1;
const PATH_KERB = 1.5;
const KERB_GRADE = 0.09;
const PATH_KERB_GRADE = 0.12;
/** A link road runs into its main road where the two overlap by this much (m). */
const OVERLAP_M = 1.5;
/** An end lies in a pit if the ground is this much (m) lower than the edge before it. */
const PIT = 1;
/** Lower than this (m) it is not a bank but the roughness of the terrain. */
const BANK = 0.25;
/** A bank up to this high (m) may be as gentle as a street that slopes down to its bridge: quays, blurred over their whole length. */
const QUAY = 3;
/** No road or track climbs like this (m per m), and no path like that: here the terrain has fallen into something the way crosses. */
const CLIFF = 0.15;
const PATH_CLIFF = 0.4;

/** Roads that may go on as a path: green bridges, farm tracks. */
const SMALL = new Set<BridgeKind>(["minor", "service", "track"]);

/** An end of a bridge on the ground: `from` is the point before it on the bridge. */
export interface FreeEnd {
  at: Point;
  from: Point;
  kind: BridgeKind;
  /** Whether it is a link road. */
  ramp?: boolean;
  /** Of the bridge. */
  length: number;
  /** How far (m) it goes on at least, if there is room: it has to come down from its end. */
  room?: number;
}

const unit = (a: Point, b: Point): Point => {
  const d = distance(a, b) || 1;
  return [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
};

/** Looks up the ways on the ground by place, as far as one looks from the ends. */
function index(ways: Road[], ends: FreeEnd[], sight: number) {
  const reach = sight + ROW_M;
  const close = new Grid<Point>(reach);
  for (const { at } of ends) close.add(...at, at);
  const cell = 24;
  const tips = new Grid<{ way: Road; atStart: boolean; p: Point }>(SNAP_M * 2);
  const segments = new Grid<{ way: Road; a: Point; b: Point }>(cell);
  for (const way of ways) {
    const { points } = way;
    let used = false;
    for (let i = 1; i < points.length; i++) {
      const p = points[i - 1];
      const q = points[i];
      const n = Math.max(1, Math.ceil(distance(p, q) / (cell * 0.75)));
      const on = (k: number): Point => [p[0] + ((q[0] - p[0]) * k) / n, p[1] + ((q[1] - p[1]) * k) / n];
      for (let k = 0; k < n; k++) {
        const x = p[0] + ((q[0] - p[0]) * (k + 0.5)) / n;
        const y = p[1] + ((q[1] - p[1]) * (k + 0.5)) / n;
        if (!close.near(x, y).length) continue;
        used = true;
        segments.add(x, y, { way, a: on(k), b: on(k + 1) });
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

/** The terrain every STEP along a line, undefined where some of it has not loaded. */
function heightsAlong(line: Point[], ground: Ground): number[] | undefined {
  const heights: number[] = [];
  let start = 0;
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const d = distance(a, b);
    for (let s = heights.length * STEP; s <= start + d; s += STEP) {
      const t = (s - start) / d;
      const h = ground(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
      if (h === undefined) return undefined;
      heights.push(h);
    }
    start += d;
  }
  return heights;
}

/**
 * The length for an end that would lie in a pit, such as an underpass that the terrain shows as an open cutting: up to
 * the far side of the pit, or if that is out of sight only to its near side.
 */
function offPit(heights: number[], length: number, cliff: number): number {
  const at = Math.round(length / STEP);
  const low = (height: number) => height - PIT;
  // From the bridge on, the last edge behind which the terrain falls and has not come up again.
  let edge: number | undefined;
  for (let i = 0; i + 1 <= at && i + 2 < heights.length; i++) {
    if (edge !== undefined && heights[i] >= low(heights[edge])) edge = undefined;
    if (edge === undefined && heights[i] - heights[i + 2] > cliff * 2 * STEP) edge = i;
  }
  if (edge === undefined || (heights[at] ?? heights[heights.length - 1]) >= low(heights[edge])) return length;
  for (let i = at + 1; i < Math.min(heights.length, SIGHT / STEP + 1); i++) if (heights[i] >= low(heights[edge])) return i * STEP;
  return edge ? edge * STEP : length;
}

/**
 * How far along its way an end has to go on to reach the top of the bank it lies on: terrain models round off the edges
 * of cuttings, quays and valleys, so at the end of a bridge the ground has often fallen already while the road is level.
 * 0 where the way climbs on as steeply, a real slope, or where there is no bank. Also over a pit farther on, with sides steeper than `cliff`.
 */
function bankTop(heights: number[], length: number, cliff: number): number {
  const last = heights.length - 1;
  const [near, half, far] = [NEAR / STEP, NEAR / STEP / 2, FAR / STEP];
  const climb = (from: number, to: number) => (to > from ? (heights[to] - heights[from]) / ((to - from) * STEP) : 0);
  /** From `k` on to where the way is level, or with `slopes` to where it climbs as it does farther on. */
  const topFrom = (k: number, slopes: boolean, reach = REACH): number | undefined => {
    for (; k < last && k * STEP < reach; k++) {
      const middle = Math.min(last, k + near);
      // Too short to tell what it does farther on: as if level.
      const beyond = slopes && last - middle >= near ? Math.max(0, climb(middle, Math.min(last, middle + far))) : 0;
      // Over the whole length and over half of it, so that the last bit of the bank counts too.
      if (Math.max(climb(k, middle), climb(k, Math.min(last, k + half))) <= LEVEL + beyond) return k;
    }
    return k === last ? k : undefined;
  };
  if (last * STEP > SIGHT) {
    // Up a cliff to the edge of a gorge, where the way is level, but not up a slope with a city on it.
    const edge = topFrom(0, false, Infinity);
    if (edge && last - edge >= near && climb(0, edge) > cliff && climb(edge, Math.min(last, edge + far)) <= LEVEL * 2) return edge * STEP;
    return bankTop(heights.slice(0, SIGHT / STEP + 1), SIGHT, cliff);
  }
  const bank = (from: number) => {
    const top = topFrom(from, false);
    return top !== undefined && heights[top] - heights[from] <= QUAY ? top : (topFrom(from, true) ?? from);
  };
  let k = bank(0);
  if (heights[k] - heights[0] < BANK) k = 0;
  // A pit or the foot of the bank a little farther on.
  for (let i = k; i + half <= last && i * STEP < LONGEST; i++) {
    if (climb(i, i + half) <= cliff) continue;
    const top = bank(i);
    if (top > i) i = k = top;
  }
  // At the end of the way all of it: where that is the mouth of a tunnel in a cliff, two metres short would be a step.
  return k === last ? length : k * STEP;
}

/**
 * How each end goes on along the road, track or path that continues there: the points after the end, none
 * where nothing continues. A share of the bridge's length, up to the next junction, but in any case up to the top of the bank. The deck then meets the terrain where it is level with the road, not at the edge
 * of what the bridge crosses, where the terrain already falls.
 */
export function approaches(ends: FreeEnd[], ways: Road[], ground: Ground): Point[][] {
  if (!ends.length || !ways.length) return ends.map(() => []);
  // No road or track climbs like the wall of a gorge: up there the bridge ends.
  const sights = ends.map(({ at, from, kind }) => {
    if (familyOf(kind) === "path") return SIGHT;
    const [ux, uy] = unit(from, at);
    const [foot, top] = [ground(...at), ground(at[0] + ux * FAR, at[1] + uy * FAR)];
    return foot !== undefined && top !== undefined && top - foot > FAR * CLIFF * 2 ? GORGE_SIGHT : SIGHT;
  });
  const { tips, segments } = index(ways, ends, Math.max(...sights));

  const row = new Grid<number>(ROW_M);
  ends.forEach(({ at }, i) => row.add(...at, i));

  /** The way ahead as far as one looks, how much of it is free (m), up to the next junction, and how far it is to a road on the ground. */
  const walk = ({ at, from, kind, ramp }: FreeEnd, sight: number, merges: boolean): { line: Point[]; free: number; edge: number } => {
    const family: Family = familyOf(kind);
    /** At a fork the road goes on as what it is, however straight a link road leaves it. */
    const isSame = ({ look }: Road) => !!look && kindOf(look.properties, [kind]) === kind && (look.properties.ramp === 1) === !!ramp;
    const line: Point[] = [at];
    const chain = new Set<Road>();
    let dir = unit(from, at);
    let length = 0;
    let width = 0;
    // Where the next junction is, and whether it is one.
    let free: number | undefined;
    while (length < sight) {
      const p = line[line.length - 1];
      const ahead = tips.near(...p).filter((t) => !chain.has(t.way) && distance(t.p, p) < SNAP_M);
      let around = ahead.filter((t) => t.way.family === family);
      if (!around.length && SMALL.has(kind)) {
        // A small road goes on as a path, but no farther than it has to.
        around = ahead.filter((t) => t.way.family === "path");
        if (around.length) free ??= length;
      }
      // Tracks that close in on each other before a switch: its own, not the one beside it.
      const own = around.filter((t) => distance(t.p, p) < SAME_M);
      const near = own.length ? own : around;
      // The edge of a tile right at a joint leaves a scrap of the way with both of its ends here: on to what follows it.
      const scraps = near.filter((t, i) => near.findIndex(({ way }) => way === t.way) < i).map(({ way }) => way);
      for (const way of scraps) chain.add(way);
      const next = near.filter(({ way }) => !scraps.includes(way));
      // None: another bridge, a tunnel, a dead end or what has not loaded. More than one: a junction.
      const isJunction = next.length !== 1;
      const onward = next
        .map(({ way, atStart }) => {
          const points = atStart ? way.points : [...way.points].reverse();
          const ahead = points.length > 1 ? unit(points[0], points[1]) : dir;
          const turn = ahead[0] * dir[0] + ahead[1] * dir[1];
          return { way, points, turn, same: turn >= STRAIGHT_ON && isSame(way) };
        })
        .sort((a, b) => +b.same - +a.same || b.turn - a.turn)[0];
      const goesOn = onward && onward.turn >= (isJunction ? STRAIGHT_ON : AHEAD);
      if (isJunction || !goesOn) free ??= length;
      if (!goesOn) break;
      const { way, points } = onward;
      chain.add(way);
      width = Math.max(width, way.width);
      for (let i = 1; i < points.length && length < sight; i++) {
        const [a, b] = [line[line.length - 1], points[i]];
        const d = distance(a, b);
        if (d < 0.05) continue;
        const t = Math.min(1, (sight - length) / d);
        line.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        length += d * t;
        dir = unit(a, b);
      }
    }
    // Another bridge that ends there comes this way as well.
    const tip = line[line.length - 1];
    const meets = tip !== at && row.near(...tip).some((j) => familyOf(ends[j].kind) === family && distance(ends[j].at, tip) < SNAP_M);
    let room = free ?? length;
    if (meets) room = Math.min(room, length / 2);
    // Not over a road or track that crosses or joins.
    let edge = Infinity;
    let start = 0;
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1], line[i]];
      const d = distance(a, b);
      for (const s of segments.near((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)) {
        if (chain.has(s.way) || s.way.family === "path") continue;
        const t = crossing(s.a, s.b, a, b);
        if (t !== undefined) room = Math.min(room, start + d * t - (width + s.way.width) / 2);
        if (s.way.family === "road" && family !== "track") {
          if (t !== undefined) edge = Math.min(edge, start + d * t - (width + s.way.width) / 2);
          // Nor onto the one it ends at, or the main road that a link road runs into.
          else if (i === line.length - 1 && closest(b, s.a, s.b).d < SNAP_M) edge = Math.min(edge, start + d - (width + s.way.width) / 2);
          else if (merges && s.way.look?.properties.ramp !== 1) edge = Math.min(edge, start + overlapFrom(a, b, s, (width + s.way.width) / 2 - OVERLAP_M));
        }
        // A track that begins beside this one and runs along it does not join here.
        const beside = unit(s.a, s.b);
        if (Math.abs(beside[0] * (b[0] - a[0]) + beside[1] * (b[1] - a[1])) > BESIDE * d) continue;
        for (const tip of [s.way.points[0], s.way.points[s.way.points.length - 1]]) {
          if (distance(tip, s.a) > 0.01 && distance(tip, s.b) > 0.01) continue;
          const hit = closest(tip, a, b);
          if (hit.d < SNAP_M) room = Math.min(room, start + d * hit.t - (width + s.way.width) / 2);
        }
      }
      start += d;
    }
    return { line: meets ? cut(line, length / 2) : line, free: Math.min(room, edge), edge };
  };

  /** The ends in the same row, whatever their kind. */
  const beside = (end: FreeEnd) => {
    const [ux, uy] = unit(end.from, end.at);
    return row.near(...end.at).filter((j) => {
      const other = ends[j];
      const [vx, vy] = unit(other.from, other.at);
      return other === end || (distance(other.at, end.at) < ROW_M && ux * vx + uy * vy > 0.95);
    });
  };
  const besides = ends.map((end) => beside(end).filter((j) => familyOf(ends[j].kind) === familyOf(end.kind)));
  // A link road alone runs into its main road there. One beside the main road's bridge goes as far as that.
  const walks = ends.map((end, i) => walk(end, sights[i], !!end.ramp && besides[i].every((j) => ends[j].ramp)));
  const cliffs = ends.map(({ kind }) => (familyOf(kind) === "path" ? PATH_CLIFF : CLIFF));
  const heights = walks.map(({ line }) => heightsAlong(line, ground));
  const tops = heights.map((h, i) => (h ? bankTop(h, lengthOf(walks[i].line), cliffs[i]) : 0));
  const lengths = walks.map(({ free }, i) =>
    Math.min(free, LONGEST, Math.max(SHORTEST, ends[i].room ?? 0, SHARE * Math.max(...besides[i].map((j) => ends[j].length)))),
  );
  /** The shorter one of two lengths, unless the end would lie on a bank there. */
  const shorter = (i: number, length: number, limit: number) => {
    if (length <= limit) return length;
    const [low, high] = [Math.max(0, limit), length].map((at) => {
      const along = heights[i] ?? [];
      return along[Math.min(along.length - 1, Math.round(at / STEP))] ?? 0;
    });
    const isPath = familyOf(ends[i].kind) === "path";
    const climb = (high - low) / (length - Math.max(0, limit));
    return high - low > (isPath ? PATH_KERB : KERB) || climb > (isPath ? PATH_KERB_GRADE : KERB_GRADE) ? length : Math.max(0, limit);
  };
  const wanted = lengths.map((length, i) => {
    const level = length < LEAST ? 0 : Math.min(...besides[i].map((j) => lengths[j]).filter((l) => l >= LEAST));
    return Math.max(level, ...besides[i].map((j) => tops[j]));
  });
  // A road that crosses or joins is about as high as this one, unless the terrain has fallen into something there.
  const alone = walks.map(({ edge }, i) => shorter(i, wanted[i], edge));
  // What a road beside it crosses on its deck, a way crosses too.
  const reached = wanted.map((length, i) => {
    const roads = alone[i] < length && ends[i].kind !== "tram" ? beside(ends[i]).filter((j) => familyOf(ends[j].kind) === "road") : [];
    return Math.min(length, Math.max(alone[i], ...roads.map((j) => alone[j])));
  });
  return walks.map(({ line }, i) => {
    let length = reached[i];
    if (ends[i].kind === "tram") {
      // The deck of the road it runs on tells how far the bridge goes.
      const roads = beside(ends[i]).filter((j) => familyOf(ends[j].kind) === "road");
      if (roads.length) length = shorter(i, length, Math.max(...roads.map((j) => reached[j])));
    }
    const seen = heights[i];
    return length ? cut(line, seen ? offPit(seen, length, cliffs[i]) : length).slice(1) : [];
  });
}

/** How far along a–b it comes closer than `most` to a road, Infinity if it does not. */
function overlapFrom(a: Point, b: Point, road: { a: Point; b: Point }, most: number): number {
  const d = distance(a, b);
  const n = Math.max(1, Math.ceil(d / STEP));
  for (let k = 0; k <= n; k++) {
    const p: Point = [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
    if (closest(p, road.a, road.b).d < most) return (d * k) / n;
  }
  return Infinity;
}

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
