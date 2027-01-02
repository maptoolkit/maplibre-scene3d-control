import { distance, familyOf } from "../bridges/network";
import type { Point } from "../bridges/types";
import type { Steps } from "../mesh";
import type { TunnelNode, TunnelPiece } from "./types";

/** Coordinates in a vector tile go from 0 to this. */
export const EXTENT = 4096;
/** Two tiles round and simplify a line that they share, each on its own: at their edge its ends differ by up to this (units of the tile). */
export const EDGE_UNITS = 3;
/** A line that runs nearly along the edge crosses it up to this many times farther on, and is still the same one if the rest lies beside it. */
const SHALLOW = 8;
const STRAIGHT = -0.9;
/**
 * Below this zoom the tiles mark a way as a tunnel only if it is at least 4 px long (of 256 in a tile), while OSM splits
 * tunnels into several ways. So much (units) of one may be missing between two marked ones.
 */
const MARKED_ZOOM = 12;
const GAP_UNITS = 64;
/** Two tunnels go on into each other if their ends point against each other (cosine), over a gap also along it. */
const AGAINST = -0.5;
const ACROSS_GAP = 0.7;

/** What is shorter (m) in a tile is no line. */
const LEAST_M = 0.1;
/** So many pieces are looked at a time. */
const STEP_PIECES = 500;

interface End {
  piece: number;
  at: 0 | 1;
  point: Point;
  /** Out of the tunnel. */
  dir: Point;
  cut: boolean;
  unit: number;
  gap: number;
  family: string;
}

/** Where another one ends beside a piece: on the stretch to its point `at`, at this fraction of it. */
interface Joint {
  at: number;
  t: number;
  p: Point;
  end: End;
}

const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1];
/** The first of these, in the order of their x, from this one on. */
function firstFrom(ends: End[], x: number): number {
  let [from, to] = [0, ends.length];
  while (from < to) {
    const middle = (from + to) >> 1;
    if (ends[middle].point[0] < x) from = middle + 1;
    else to = middle;
  }
  return from;
}
export const directionOf = (a: Point, b: Point): Point => {
  const d = distance(a, b) || 1;
  return [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
};
/** How far apart (m) ends at the edge of two tiles may be and still be one place, `unit` m being what the coarser tile can tell. */
export const reachOf = (unit: number) => unit * EDGE_UNITS * SHALLOW;
/** Whether two ends at the edge of two tiles are one place; `dir` points out of the tunnel. */
export function meetAtEdge(a: { point: Point; dir: Point }, b: { point: Point; dir: Point }, unit: number): boolean {
  const near = unit * EDGE_UNITS;
  const against = dot(a.dir, b.dir);
  const d = distance(a.point, b.point);
  if (d <= near) return against < AGAINST;
  if (d > reachOf(unit) || against > STRAIGHT) return false;
  const along = dot(a.dir, [b.point[0] - a.point[0], b.point[1] - a.point[1]]);
  return d * d - along * along <= near * near;
}
const touches = (p: Point, [x0, y0, x1, y1]: number[], by: number) => p[0] >= x0 - by && p[0] <= x1 + by && p[1] >= y0 - by && p[1] <= y1 + by;

/**
 * Tells which ends of the pieces from coarse tiles are one place: there a metre is less than the tile can
 * tell. The two tubes of a motorway have the same mouth in them, and where a tunnel ends in one, its next part may begin
 * a few units on. Pieces of finer tiles keep to themselves, unless they end where the coarse ones begin.
 * `tileM`: the length (m) of a tile's side at a zoom.
 */
export function* joinCoarse(pieces: TunnelPiece[], isCoarse: (piece: TunnelPiece) => boolean, tileM: (zoom: number) => number): Steps<TunnelPiece[]> {
  const out: TunnelPiece[] = [];
  const add = (piece: TunnelPiece) => {
    const last = piece.points.length - 1;
    const coarse = isCoarse(piece);
    const unit = tileM(piece.tileZoom) / EXTENT;
    const gap = unit * (piece.tileZoom < MARKED_ZOOM ? GAP_UNITS : EDGE_UNITS);
    out.push({ ...piece, open: [...(piece.open ?? [false, false])] });
    return ([0, 1] as const).flatMap((at): End[] => {
      const cut = !!piece.cut?.[at];
      if (!coarse && !cut) return [];
      const [point, before] = at ? [piece.points[last], piece.points[last - 1]] : piece.points;
      return [{ piece: out.length - 1, at, point, dir: directionOf(before, point), cut, unit, gap, family: familyOf(piece.kind) }];
    });
  };
  const ends = pieces.filter(({ points }) => points.some((p) => distance(p, points[0]) > LEAST_M)).flatMap(add);
  yield;
  const nodeOf = new Map<End, TunnelNode>();
  const endsAt = new Map<TunnelNode, End[]>();
  const share = (a: End, b: End, apart = false) => {
    const from = nodeOf.get(b);
    const to = nodeOf.get(a) ?? from ?? {};
    const here = endsAt.get(to) ?? [];
    endsAt.set(to, here);
    for (const end of [a, b, ...((from !== to && from && endsAt.get(from)) || [])]) {
      if (nodeOf.get(end) === to) continue;
      nodeOf.set(end, to);
      here.push(end);
    }
    if (apart || from?.apart) to.apart = true;
  };

  // At the edges of the tiles each end has one other, the nearest.
  const pairs: { a: End; b: End; d: number }[] = [];
  const cuts = ends.filter(({ cut }) => cut).sort((a, b) => a.point[0] - b.point[0]);
  const widest = reachOf(Math.max(0, ...cuts.map(({ unit }) => unit)));
  cuts.forEach((a, i) => {
    for (let j = i + 1; j < cuts.length && cuts[j].point[0] - a.point[0] <= widest; j++) {
      const b = cuts[j];
      if (a.piece !== b.piece && out[a.piece].kind === out[b.piece].kind && meetAtEdge(a, b, Math.max(a.unit, b.unit)))
        pairs.push({ a, b, d: distance(a.point, b.point) });
    }
  });
  for (const { a, b } of pairs.sort((p, q) => p.d - q.d)) if (!nodeOf.has(a) && !nodeOf.has(b)) share(a, b);
  for (const end of ends) {
    const piece = out[end.piece];
    if (nodeOf.has(end)) piece.open![end.at] = false;
    // Beyond a finer tile this one may be no tunnel for the coarser tile there.
    else if (!isCoarse(piece)) piece.open![end.at] = true;
  }

  yield;
  // Within the tiles: one that goes on in the direction in which the other ends.
  const free = ends.filter((end) => !end.cut).sort((a, b) => a.point[0] - b.point[0]);
  const most = Math.max(0, ...free.map(({ gap }) => gap));
  free.forEach((a, i) => {
    for (let j = i + 1; j < free.length && free[j].point[0] - a.point[0] <= most; j++) {
      const b = free[j];
      if (a.piece === b.piece || a.family !== b.family || dot(a.dir, b.dir) > AGAINST) continue;
      const d = distance(a.point, b.point);
      if (d > Math.max(a.gap, b.gap)) continue;
      const isGap = d > Math.max(a.unit, b.unit) * EDGE_UNITS;
      if (isGap && dot(a.dir, directionOf(a.point, b.point)) < ACROSS_GAP) continue;
      share(a, b, isGap);
    }
  });

  yield;

  // One that ends beside another: a fork, or the shorter of two tubes. It is as deep as that one there.
  const joints = new Map<number, Joint[]>();
  const coarse = out.flatMap((piece, i) => {
    if (!isCoarse(piece)) return [];
    const [xs, ys] = [piece.points.map(([x]) => x), piece.points.map(([, y]) => y)];
    return [{ piece, i, family: familyOf(piece.kind), box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] }];
  });
  const widestFree = Math.max(0, ...free.map(({ unit }) => unit)) * EDGE_UNITS;
  for (const { piece, i, family, box } of coarse) {
    if (i % STEP_PIECES === STEP_PIECES - 1) yield;
    for (let e = firstFrom(free, box[0] - widestFree); e < free.length && free[e].point[0] <= box[2] + widestFree; e++) {
      const end = free[e];
      const near = end.unit * EDGE_UNITS;
      if (i === end.piece || family !== end.family || !touches(end.point, box, near)) continue;
      const { points } = piece;
      let best: (Omit<Joint, "end"> & { d: number }) | undefined;
      for (let k = 1; k < points.length; k++) {
        const [a, b] = [points[k - 1], points[k]];
        const l2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
        const t = l2 ? Math.max(0, Math.min(1, ((end.point[0] - a[0]) * (b[0] - a[0]) + (end.point[1] - a[1]) * (b[1] - a[1])) / l2)) : 0;
        const p: Point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        const d = distance(p, end.point);
        if (d <= near && d < (best?.d ?? Infinity)) best = { at: k, t, p, d };
      }
      const isEnd = [points[0], points[points.length - 1]].some((p) => distance(p, best?.p ?? end.point) <= near);
      if (!best || isEnd) continue;
      if (!joints.has(i)) joints.set(i, []);
      const known = joints.get(i)!;
      const same = known.find(({ p }) => distance(p, best.p) <= near);
      if (same) share(same.end, end);
      else {
        if (!nodeOf.has(end)) share(end, end);
        known.push({ at: best.at, t: best.t, p: best.p, end });
      }
    }
  }

  for (const end of ends) {
    const piece = out[end.piece];
    const node = nodeOf.get(end);
    if (node || isCoarse(piece)) (piece.nodes ??= [undefined, undefined])[end.at] = node ?? {};
  }
  return joints.size ? out.flatMap((piece, i) => splitAt(piece, joints.get(i) ?? [], (end) => nodeOf.get(end)!)) : out;
}

/** The parts of a piece between the points where others end beside it. */
function splitAt(piece: TunnelPiece, joints: Joint[], nodeOf: (end: End) => TunnelNode): TunnelPiece[] {
  if (!joints.length) return [piece];
  const { points, nodes = [undefined, undefined], open = [false, false] } = piece;
  const parts: TunnelPiece[] = [];
  let [from, start]: [number, Point[]] = [0, []];
  let [node, isOpen] = [nodes[0], open[0]];
  for (const joint of [...joints].sort((a, b) => a.at - b.at || a.t - b.t)) {
    const { p } = joint;
    const here = nodeOf(joint.end);
    parts.push({ ...piece, points: [...start, ...points.slice(from, joint.at), p], nodes: [node, here], open: [isOpen, false] });
    [from, start, node, isOpen] = [joint.at, [p], here, false];
  }
  parts.push({ ...piece, points: [...start, ...points.slice(from)], nodes: [node, nodes[1]], open: [isOpen, open[1]] });
  return parts;
}
