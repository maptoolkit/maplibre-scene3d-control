import { SIGHT } from "../bridges/approaches";
import { closest, familyOf, Grid, SNAP_M, tightOver, type Recall } from "../bridges/network";
import type { BridgeKind, Ground, Point, Road } from "../bridges/types";
import { PORTAL_HEIGHTS, widthOf, type TunnelKind, type TunnelPiece } from "./types";

/** Distance (m) between two stations along a tunnel. */
const STATION_M = 10;
/** Under the ground a tunnel lies at least this deep (m), once more for every `layer` below the first. */
const DEPTH_M = 7;
/** ... and gets there from its portal no steeper than this (m per m). */
const DESCENT = 0.08;
/** A portal stands only where the ground covers the tunnel within this distance (m): in the open it would be a gate. */
const COVERED_M = 40;
/** The terrain rounds off the foot of a slope as well: a portal moves out by up to this (m) to where the road stops climbing this much. */
const FOOT_M = 12;
const FOOT_CLIMB = 0.06;
const COVER_STEP = 2;
/** The dark of a portal begins this far (m) behind its front. */
export const RECESS_M = 1.2;
/** A bridge lies ahead of a mouth if it begins in this direction (cosine). */
const AHEAD = 0.9;

export interface TunnelStation {
  x: number;
  y: number;
  at: number;
  /** Height of the road. */
  base: number;
}
/** The mouth of a tunnel: the stations from the end to where the ground covers it, with the height of its roof above the road. */
export type Portal = (TunnelStation & { roof: number })[];
export interface Tunnel {
  kind: TunnelKind;
  ramp: boolean;
  /** With the height of the terrain above. */
  stations: (TunnelStation & { ground: number })[];
  /** Whether it goes on beyond the start / the end in a tile that has not loaded. */
  open: [start: boolean, end: boolean];
  portals: Portal[];
  /** The ways in front of its ends, up the slope it goes into, from their round caps on. */
  mouths: Point[][];
  /** Both ends are known: its heights hold when one of them goes out of view. */
  settled: boolean;
}

interface Line {
  points: Point[];
  layers: number[];
  kind: TunnelKind;
  ramp: boolean;
  nodes: [number, number];
}

const distance = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** The pieces of the tiles as whole lines between their ends and forks. */
function join(pieces: TunnelPiece[]) {
  const nodes: { point: Point; family: string; lines: Set<number>; open: boolean }[] = [];
  const grid = new Grid<number>(SNAP_M * 2);
  const nodeAt = (p: Point, family: string) => {
    for (const n of grid.near(...p)) if (nodes[n].family === family && distance(nodes[n].point, p) < SNAP_M) return n;
    nodes.push({ point: p, family, lines: new Set(), open: false });
    grid.add(...p, nodes.length - 1);
    return nodes.length - 1;
  };
  const lines: (Line | undefined)[] = [];
  for (const { points, kind, ramp, layer, open } of pieces) {
    const ends = [nodeAt(points[0], familyOf(kind)), nodeAt(points[points.length - 1], familyOf(kind))] as [number, number];
    if (ends[0] === ends[1]) continue;
    ends.forEach((n, i) => {
      nodes[n].lines.add(lines.length);
      nodes[n].open ||= !!open?.[i];
    });
    lines.push({ points, layers: points.slice(1).map(() => layer), kind, ramp, nodes: ends });
  }
  nodes.forEach((node, n) => {
    if (node.lines.size !== 2) return;
    const [i, j] = [...node.lines];
    const [a, b] = [lines[i]!, lines[j]!];
    const [from, to] = [a, b].map((l) => l.nodes[l.nodes[0] === n ? 1 : 0]);
    if (a.kind !== b.kind || a.ramp !== b.ramp || from === to) return;
    const turned = (l: Line, turn: boolean) => (turn ? { points: [...l.points].reverse(), layers: [...l.layers].reverse() } : l);
    const [head, tail] = [turned(a, a.nodes[0] === n), turned(b, b.nodes[1] === n)];
    lines[i] = { ...a, points: [...head.points, ...tail.points.slice(1)], layers: [...head.layers, ...tail.layers], nodes: [from, to] };
    lines[j] = undefined;
    nodes[to].lines.delete(j);
    nodes[to].lines.add(i);
    node.lines.clear();
  });
  return { nodes, lines: lines.filter((l): l is Line => !!l) };
}

function stationsAlong({ points, layers }: Line) {
  const out = [{ x: points[0][0], y: points[0][1], at: 0, layer: layers[0] }];
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const d = distance(a, b);
    if (d < 0.05) continue;
    const n = Math.ceil(d / STATION_M);
    const start = out[out.length - 1].at;
    for (let k = 1; k <= n; k++)
      out.push({ x: a[0] + ((b[0] - a[0]) * k) / n, y: a[1] + ((b[1] - a[1]) * k) / n, at: start + (d * k) / n, layer: layers[i - 1] });
  }
  return out;
}

/**
 * Tunnels from the lines of the loaded tiles. The mirror image of a bridge: at its portals a tunnel lies on the ground,
 * between them it runs straight and gives way only downwards where the ground would not cover it. An end that is not
 * known, out of view in most cases, goes on level. A bridge that begins at its mouth does so on the ground as well: the
 * deck leads right into the portal.
 */
export function buildTunnels(
  pieces: TunnelPiece[],
  ground: Ground,
  recall: Recall = () => undefined,
  ways: Road[] = [],
  bridges: { points: Point[]; kind: BridgeKind }[] = [],
): Tunnel[] {
  const { nodes, lines } = join(pieces);
  const tips = new Grid<{ p: Point; family?: string }>(SNAP_M * 2);
  if (lines.length) for (const { points, family } of ways) for (const p of [points[0], points[points.length - 1]]) tips.add(...p, { p, family });
  const heads = new Grid<{ p: Point; family: string }>(SIGHT);
  if (lines.length)
    for (const { points, kind } of bridges) for (const p of [points[0], points[points.length - 1]]) heads.add(...p, { p, family: familyOf(kind) });
  /** Ends at that of one bridge, which is on the ground there. At a junction of bridges the decks may be higher. */
  const atBridge = nodes.map(({ point, family, lines }) => {
    const meets = (p: Point) => distance(p, point) < SNAP_M;
    if (lines.size !== 1 || !heads.near(...point).some((t) => t.family === family && meets(t.p))) return false;
    const touches = (points: Point[]) => points.some((p, i) => i > 0 && closest(point, points[i - 1], p).d < SNAP_M);
    return bridges.filter(({ points, kind }) => familyOf(kind) === family && touches(points)).length === 1;
  });
  const isPortal = nodes.map(
    ({ point, family, lines, open }, n) =>
      lines.size === 1 && !open && (atBridge[n] || tips.near(...point).some((t) => t.family === family && distance(t.p, point) < SNAP_M)),
  );
  /** How far (m) a portal stands in front of the tunnel's end. */
  const moved = new Map<number, number>();
  const mouths = new Map<number, Point[]>();
  // The rise of the terrain in front of the mouth goes into the portal.
  for (const line of lines)
    line.nodes.forEach((n, end) => {
      if (!isPortal[n]) return;
      const { points } = line;
      const [at, from] = end ? [points[points.length - 1], points[points.length - 2]] : points;
      const d = distance(from, at) || 1;
      const out = (s: number): Point => [at[0] + ((at[0] - from[0]) / d) * s, at[1] + ((at[1] - from[1]) / d) * s];
      // The deck of a bridge goes on over the ground, if need be up to the mouth: in front of that the portal would be below it.
      let room = FOOT_M;
      for (const { p, family } of heads.near(...at)) {
        const gap = distance(p, at);
        const ahead = (p[0] - at[0]) * (at[0] - from[0]) + (p[1] - at[1]) * (at[1] - from[1]);
        if (family === nodes[n].family && (gap < SNAP_M || ahead > AHEAD * gap * d)) room = Math.min(room, gap - SIGHT);
      }
      let s = 0;
      while (s < room && (ground(...out(s)) ?? 0) - (ground(...out(s + COVER_STEP)) ?? 1e4) > FOOT_CLIMB * COVER_STEP) s += COVER_STEP;
      moved.set(n, s);
      if (!s) return;
      const foot = out(s);
      mouths.set(n, [at, out(s + widthOf(line) / 2)]);
      line.points = end ? [...points, foot] : [foot, ...points];
      line.layers = end ? [...line.layers, line.layers[line.layers.length - 1]] : [line.layers[0], ...line.layers];
      nodes[n].point = foot;
    });
  const kindAt = new Map<number, TunnelKind>();
  for (const { nodes, kind } of lines) for (const n of nodes) kindAt.set(n, kind);
  const given = nodes.map(({ point, open, lines }, n) => {
    if (lines.size !== 1) return undefined;
    return open ? recall(kindAt.get(n)!, ...point) : ground(...point);
  });

  // The highest a tunnel may lie at each station: under the ground, from its portals on a slope down to there.
  const shapes = lines.map((line) => {
    const stations = stationsAlong(line);
    const { at: length } = stations[stations.length - 1];
    const above = stations.map((s) => ground(s.x, s.y) ?? 1e4);
    const most = stations.map((s, i) => {
      const depth = DEPTH_M * Math.max(1, -s.layer);
      const away = Math.min(...line.nodes.map((n, end) => (nodes[n].lines.size === 1 && !nodes[n].open ? (end ? length - s.at : s.at) : Infinity)));
      return above[i] - Math.min(depth, away * DESCENT);
    });
    return { line, stations, length, above, most };
  });
  const ceiling = nodes.map(() => 1e4);
  for (const { line, most } of shapes) line.nodes.forEach((n, end) => (ceiling[n] = Math.min(ceiling[n], most[end ? most.length - 1 : 0])));

  const links = nodes.map(() => [] as { to: number; weight: number }[]);
  for (const { line, length } of shapes)
    for (const [n, to] of [line.nodes, [line.nodes[1], line.nodes[0]]]) links[n].push({ to, weight: (line.ramp ? 1e-3 : 1) / Math.max(1, length) });
  const heights = given.map((h) => h ?? NaN);
  const settled = nodes.map(() => false);
  const seen = new Set<number>();
  nodes.forEach((_, start) => {
    if (!links[start].length || seen.has(start)) return;
    const members = new Set([start]);
    for (const n of members) for (const { to } of links[n]) members.add(to);
    for (const n of members) seen.add(n);
    const known = [...members].filter((n) => given[n] !== undefined);
    const free = [...members].filter((n) => given[n] === undefined);
    // Nothing known: level, where the ground covers all of it.
    const lowest = () => Math.min(...shapes.filter(({ line }) => members.has(line.nodes[0])).flatMap(({ most }) => most));
    const level = known.length ? known.reduce((sum, n) => sum + given[n]!, 0) / known.length : lowest();
    for (const n of members) settled[n] = known.length > 0 && free.every((f) => links[f].length > 1);
    for (const n of free) heights[n] = Math.min(level, ceiling[n]);
    if (known.length)
      for (let round = 0, change = 1; round < 500 && change > 0.01; round++) {
        change = 0;
        for (const n of free) {
          const total = links[n].reduce((sum, l) => sum + l.weight, 0);
          const next = Math.min(ceiling[n], links[n].reduce((sum, l) => sum + l.weight * heights[l.to], 0) / total);
          change = Math.max(change, Math.abs(next - heights[n]));
          heights[n] = next;
        }
      }
  });

  return shapes.map(({ line, stations, above, most }): Tunnel => {
    const last = stations.length - 1;
    const [start, end] = line.nodes.map((n) => heights[n]);
    const base = tightOver(
      stations.map((s) => s.at),
      most.map((h, i) => -(i === 0 ? start : i === last ? end : h)),
    );
    const along = stations.map(({ x, y, at }, i) => ({ x, y, at, base: -base[i], ground: above[i] }));
    const portals = ([0, 1] as const).flatMap((k) => {
      if (!isPortal[line.nodes[k]]) return [];
      const portal = portalOf(
        k ? [...along].reverse().map((s) => ({ ...s, at: along[last].at - s.at })) : along,
        PORTAL_HEIGHTS[line.kind] + 1,
        atBridge[line.nodes[k]] ? 0 : (moved.get(line.nodes[k]) ?? 0) + widthOf(line) / 2,
        ground,
      );
      return portal ? [portal] : [];
    });
    return {
      kind: line.kind,
      ramp: line.ramp,
      stations: along,
      portals,
      mouths: line.nodes.flatMap((n) => (mouths.has(n) ? [mouths.get(n)!] : [])),
      open: [nodes[line.nodes[0]].open, nodes[line.nodes[1]].open],
      settled: line.nodes.every((n) => settled[n]),
    };
  });
}

/**
 * The stations of a tunnel from its start to where the ground is `cover` above it. The line of the style goes on over the
 * terrain for `line` metres with its round cap, not at a bridge: the roof stays above that.
 */
function portalOf(stations: TunnelStation[], cover: number, line: number, ground: Ground): Portal | undefined {
  const out: Portal = [];
  const most = Math.min(COVERED_M, stations[stations.length - 1].at / 2);
  for (let at = 0, i = 1; at <= most; at += COVER_STEP) {
    while (i < stations.length - 1 && stations[i].at < at) i++;
    const [a, b] = [stations[i - 1], stations[i]];
    const t = (at - a.at) / (b.at - a.at || 1);
    const s = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, at, base: a.base + (b.base - a.base) * t };
    const g = ground(s.x, s.y);
    if (g === undefined) return undefined;
    const overLine = line > 0 && at < line + COVER_STEP;
    out.push({ ...s, roof: overLine ? Math.max(cover, g - s.base + 0.5) : cover });
    if (overLine || g <= s.base + cover) continue;
    if (line) return out;
    // Out over the end of the deck, so that the dark begins where the ground does: a cliff would bury it.
    const [first, last] = [out[0], s];
    const d = Math.hypot(last.x - first.x, last.y - first.y) || 1;
    return [{ ...first, x: first.x - ((last.x - first.x) / d) * RECESS_M, y: first.y - ((last.y - first.y) / d) * RECESS_M, at: -RECESS_M }, ...out];
  }
  return undefined;
}
