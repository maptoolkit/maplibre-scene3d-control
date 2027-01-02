import { SIGHT } from "../bridges/approaches";
import { closest, crossing, familyOf, Grid, SNAP_M, tightOver, type Recall } from "../bridges/network";
import type { BridgeKind, Ground, Point, Road } from "../bridges/types";
import { finish, type Steps } from "../mesh";
import { directionOf, EXTENT, meetAtEdge } from "./coarse";
import { isCoveredKind, PORTAL_HEIGHTS, widthOf, type TunnelKind, type TunnelNode, type TunnelPiece } from "./types";

/** Distance (m) between two stations along a tunnel from tiles of this zoom on. In a coarser one the terrain has less detail, too. */
const STATION_M = 10;
const STATION_ZOOM = 14;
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
/** The terrain is asked for this many stations at a time. */
const STEP_STATIONS = 1500;
/** ... and a network of tunnels finds its heights in so many rounds at a time. */
const STEP_ROUNDS = 50;
/** The street that ends at a mouth, or one that joins there, does not cross the portal: that begins this far (m) behind it. */
const CLEAR_M = 6;
/** A street crosses a portal whose roof is up to this far (m) above the ground there: the roof goes down below the street instead. */
const OVER_STREET_M = 2;
const BELOW_STREET_M = 0.3;
/** Stands for the height (m) of ground that has not loaded: above all there is. */
const UNKNOWN = 1e4;
const HIGHEST = 9e3;
/** The dark of a portal begins this far (m) behind its front. */
export const RECESS_M = 1.2;
/** A bridge lies ahead of a mouth if it begins in this direction (cosine). */
const AHEAD = 0.9;
/** What needs a rise above it (`COVERED_KINDS`) is a tunnel from this height (m) of the terrain over its ends on ... */
const RISE_M = 3;
/** ... and this length (m): no bank is narrower. With its ends out of view only the length tells: a passage is not that long. */
const LEAST_M = 15;
const LONG_M = 150;
/** A network is one if so much of its length is below a rise: the passages of a station reach below a bank here and there. */
const UNDER_SHARE = 0.3;
const CELL_M = 24;
/** What the coordinates of a tile can tell at the equator (m), divided by 2 ** zoom. */
const UNIT_M = 40075016.686 / EXTENT;
/**
 * A tile whose ground is out of view does not load, although a deep tunnel below it may be in view. Two ends that lie this
 * close (m) across it and point at each other within these angles (rad), the second one off a common arc, are one tunnel.
 */
const GAP_M = 2500;
const GAP_TURN = 0.45;
const GAP_OFF = 0.1;
/** The direction of an end is that of its last metres. */
const HEADING_M = 20;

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
  /** What the tiles say of each stretch between two stations. */
  looks: TunnelPiece[];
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
  /** The piece that each stretch between two points is from. */
  pieces: TunnelPiece[];
  kind: TunnelKind;
  ramp: boolean;
  nodes: [number, number];
}

/** What joins up. Service roads do so on their own: whether they are tunnels at all is another question than for a road. */
const groupOf = (kind: TunnelKind) => (kind === "service" ? kind : familyOf(kind));

/** Whether a tunnel goes on as such a way outside. A path may do so as a road, and the other way round. */
const goesOnAs = (tunnel: string, way?: string) => way === tunnel || ((tunnel === "path" || tunnel === "service") && way !== "track");

const distance = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** Which way (rad) a line goes on from its start / its end. */
function headingOf(points: Point[], end: boolean) {
  const from = end ? [...points].reverse() : points;
  const back = from.find((p) => distance(p, from[0]) > HEADING_M) ?? from[from.length - 1];
  return Math.atan2(from[0][1] - back[1], from[0][0] - back[0]);
}

const turnOf = (from: number, to: number) => Math.atan2(Math.sin(to - from), Math.cos(to - from));

/** An arc from one point to another that leaves in the one direction (rad) and arrives in the other. */
function arc(a: Point, leaving: number, b: Point, arriving: number): Point[] {
  const turn = turnOf(leaving, arriving);
  if (Math.abs(turn) < 0.02) return [a, b];
  // The tangents meet halfway, each on its own side: the middle of them is the control point of a parabola.
  const reach = distance(a, b) / 2;
  const mid = (i: 0 | 1, f: typeof Math.cos) => (a[i] + f(leaving) * reach + b[i] - f(arriving) * reach) / 2;
  const [x, y] = [mid(0, Math.cos), mid(1, Math.sin)];
  return Array.from({ length: 9 }, (_, i) => {
    const t = i / 8;
    const at = (from: number, over: number, to: number) => (1 - t) ** 2 * from + 2 * t * (1 - t) * over + t * t * to;
    return [at(a[0], x, b[0]), at(a[1], y, b[1])];
  });
}

/**
 * Where a tunnel ends at the middle of another one, as a crossover between two tracks or a ramp does, that one is cut: it
 * is a fork then, and no end on the ground.
 */
function forked(pieces: TunnelPiece[]): TunnelPiece[] {
  const canFork = ({ kind }: TunnelPiece) => !isCoveredKind(kind);
  const ends = new Grid<{ p: Point; piece: TunnelPiece }>(CELL_M);
  for (const piece of pieces) {
    if (!canFork(piece)) continue;
    const { points, open, nodes } = piece;
    for (const end of [0, 1]) {
      const p = points[end && points.length - 1];
      if (!open?.[end] && !nodes?.[end]) ends.add(...p, { p, piece });
    }
  }
  return pieces.flatMap((piece) => {
    if (!canFork(piece)) return [piece];
    const { points, cut, open, nodes } = piece;
    const first = points[0];
    const last = points[points.length - 1];
    const forks: { i: number; p: Point; along: number }[] = [];
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]];
      const near = new Set<{ p: Point; piece: TunnelPiece }>();
      const n = Math.max(1, Math.ceil(distance(a, b) / CELL_M));
      for (let k = 0.5; k < n; k++) for (const tip of ends.near(a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n)) near.add(tip);
      for (const { p, piece: other } of near) {
        if (other === piece || groupOf(other.kind) !== groupOf(piece.kind)) continue;
        if (distance(p, first) < SNAP_M || distance(p, last) < SNAP_M || closest(p, a, b).d >= SNAP_M) continue;
        if (!forks.some((f) => distance(f.p, p) < SNAP_M)) forks.push({ i, p, along: distance(a, p) });
      }
    }
    if (!forks.length) return [piece];
    forks.sort((a, b) => a.i - b.i || a.along - b.along);
    return [...forks, undefined].map((to, k) => {
      const from = forks[k - 1];
      return {
        ...piece,
        points: [...(from ? [from.p] : []), ...points.slice(from?.i ?? 0, to?.i), ...(to ? [to.p] : [])],
        cut: cut && [!from && cut[0], !to && cut[1]],
        open: open && [!from && open[0], !to && open[1]],
        nodes: nodes && [from ? undefined : nodes[0], to ? undefined : nodes[1]],
      };
    });
  });
}

/** The pieces of the tiles as whole lines between their ends and forks. */
function join(pieces: TunnelPiece[]) {
  const nodes: { point: Point; family: string; lines: Set<number>; open: boolean; apart?: boolean }[] = [];
  const grid = new Grid<number>(SNAP_M * 2);
  const named = new Map<TunnelNode, number>();
  const nodeAt = (p: Point, family: string, node?: TunnelNode) => {
    if (node) {
      if (!named.has(node)) named.set(node, nodes.push({ point: p, family, lines: new Set(), open: false, apart: node.apart }) - 1);
      return named.get(node)!;
    }
    for (const n of grid.near(...p)) if (nodes[n].family === family && distance(nodes[n].point, p) < SNAP_M) return n;
    nodes.push({ point: p, family, lines: new Set(), open: false });
    grid.add(...p, nodes.length - 1);
    return nodes.length - 1;
  };
  const lines: (Line | undefined)[] = [];
  for (const piece of forked(pieces)) {
    const { points, kind, ramp, open, nodes: places } = piece;
    const ends = [nodeAt(points[0], groupOf(kind), places?.[0]), nodeAt(points[points.length - 1], groupOf(kind), places?.[1])] as [number, number];
    if (ends[0] === ends[1]) continue;
    ends.forEach((n, i) => {
      nodes[n].lines.add(lines.length);
      nodes[n].open ||= !!open?.[i];
    });
    lines.push({ points, pieces: points.slice(1).map(() => piece), kind, ramp, nodes: ends });
  }
  // Where tiles of two zooms meet, each has rounded the line on its own.
  const torn = nodes.flatMap(({ lines: at, open, point }, n) => {
    if (open || at.size !== 1) return [];
    const { points, pieces: of, kind, ramp, nodes: ends } = lines[[...at][0]]!;
    const end = ends[1] === n;
    const piece = of[end ? of.length - 1 : 0];
    if (!piece.cut?.[end ? 1 : 0] || piece.nodes?.[end ? 1 : 0]) return [];
    return [{ n, point, piece, kind, ramp, dir: directionOf(...((end ? points.slice(-2) : [points[1], points[0]]) as [Point, Point])) }];
  });
  const seams = torn.flatMap((a, i) =>
    torn.slice(i + 1).flatMap((b) => {
      if (a.kind !== b.kind || a.ramp !== b.ramp || a.piece.tileZoom === b.piece.tileZoom) return [];
      return meetAtEdge(a, b, UNIT_M / 2 ** Math.min(a.piece.tileZoom, b.piece.tileZoom)) ? [{ a, b, d: distance(a.point, b.point) }] : [];
    }),
  );
  const sewn = new Set<number>();
  for (const { a, b } of seams.sort((p, q) => p.d - q.d)) {
    if (sewn.has(a.n) || sewn.has(b.n)) continue;
    for (const { n } of [a, b]) {
      sewn.add(n);
      nodes[n].lines.add(lines.length);
    }
    lines.push({ points: [a.point, b.point], pieces: [a.piece], kind: a.kind, ramp: a.ramp, nodes: [a.n, b.n] });
  }
  // Across a tile that has not loaded.
  const loose = nodes.flatMap(({ lines: at, open, point }, n) => {
    if (!open || at.size !== 1) return [];
    const { points, pieces: of, kind, ramp, nodes: ends } = lines[[...at][0]]!;
    const end = ends[1] === n;
    return [{ n, point, piece: of[end ? of.length - 1 : 0], kind, ramp, heading: headingOf(points, end) }];
  });
  const pairs = loose.flatMap((a, i) =>
    loose.slice(i + 1).flatMap((b) => {
      const d = distance(a.point, b.point);
      if (a.kind !== b.kind || a.ramp !== b.ramp || d > GAP_M || d < SNAP_M) return [];
      const across = Math.atan2(b.point[1] - a.point[1], b.point[0] - a.point[0]);
      const [leaving, arriving] = [turnOf(a.heading, across), turnOf(across, b.heading + Math.PI)];
      const off = Math.abs(leaving - arriving);
      return Math.max(Math.abs(leaving), Math.abs(arriving)) < GAP_TURN && off < GAP_OFF ? [{ a, b, off }] : [];
    }),
  );
  for (const { a, b } of pairs.sort((p, q) => p.off - q.off)) {
    if (!nodes[a.n].open || !nodes[b.n].open) continue;
    for (const { n } of [a, b]) {
      nodes[n].open = false;
      nodes[n].lines.add(lines.length);
    }
    const points = arc(a.point, a.heading, b.point, b.heading + Math.PI);
    lines.push({ points, pieces: points.slice(1).map(() => a.piece), kind: a.kind, ramp: a.ramp, nodes: [a.n, b.n] });
  }
  nodes.forEach((node, n) => {
    if (node.lines.size !== 2) return;
    const [i, j] = [...node.lines];
    const [a, b] = [lines[i]!, lines[j]!];
    const [from, to] = [a, b].map((l) => l.nodes[l.nodes[0] === n ? 1 : 0]);
    if (a.kind !== b.kind || a.ramp !== b.ramp || from === to || node.apart) return;
    // Side by side at the edge of what has loaded each goes on for itself.
    if (node.open && Math.abs(turnOf(...([a, b].map((l) => headingOf(l.points, l.nodes[1] === n)) as [number, number]))) < Math.PI / 2) return;
    const turned = (l: Line, turn: boolean) => (turn ? { points: [...l.points].reverse(), pieces: [...l.pieces].reverse() } : l);
    const [head, tail] = [turned(a, a.nodes[0] === n), turned(b, b.nodes[1] === n)];
    lines[i] = { ...a, points: [...head.points, ...tail.points.slice(1)], pieces: [...head.pieces, ...tail.pieces], nodes: [from, to] };
    lines[j] = undefined;
    nodes[to].lines.delete(j);
    nodes[to].lines.add(i);
    node.lines.clear();
  });
  return { nodes, lines: lines.filter((l): l is Line => !!l) };
}

/** Each with the piece it is from, the first one with that of the next. */
function stationsAlong({ points, pieces }: Line) {
  const out = [{ x: points[0][0], y: points[0][1], at: 0, piece: pieces[0] }];
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const d = distance(a, b);
    if (d < 0.05) continue;
    const piece = pieces[i - 1];
    const n = Math.ceil(d / (STATION_M * 2 ** Math.max(0, STATION_ZOOM - piece.tileZoom)));
    const start = out[out.length - 1].at;
    for (let k = 1; k <= n; k++) out.push({ x: a[0] + ((b[0] - a[0]) * k) / n, y: a[1] + ((b[1] - a[1]) * k) / n, at: start + (d * k) / n, piece });
  }
  return out;
}

/** Places every 10 m or so along a line and at its ends, however many bends it has, and its length. */
function samplesOf(points: Point[]) {
  const length = points.reduce((sum, p, i) => (i ? sum + distance(points[i - 1], p) : 0), 0);
  const step = length / Math.max(1, Math.round(length / STATION_M));
  const samples = [{ p: points[0], at: 0 }];
  let at = 0;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const d = distance(a, b);
    for (let next = samples.length * step; d && next <= at + d + 1e-6; next = samples.length * step) {
      const t = (next - at) / d;
      samples.push({ p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], at: next });
    }
    at += d;
  }
  return { samples, length };
}

/**
 * The lines without those that need the terrain to rise above them where it does not: from its height where they come out,
 * straight from one end to the other, in a network from the highest of its ends on. And the ends of the others that lie at
 * another tunnel instead of on the ground.
 */
function throughGround({ nodes, lines }: ReturnType<typeof join>, ground: Ground, recall: Recall, inside: () => Point[][]) {
  const within = new Set<number>();
  const covered = lines.filter(({ kind }) => isCoveredKind(kind));
  if (!covered.length) return { lines, within };
  const linesAt = nodes.map(() => [] as Line[]);
  for (const line of covered) for (const n of line.nodes) linesAt[n].push(line);
  let meets: ((p: Point) => boolean) | undefined;
  const isTunnel = (network: Set<Line>) => {
    const members = [...network].map((line) => ({ line, ...samplesOf(line.points) }));
    const length = members.reduce((sum, m) => sum + m.length, 0);
    if (length < LEAST_M) return false;
    const terrain = members.map(({ samples }) => samples.map(({ p }) => ground(...p) ?? NaN));
    const ends = [...new Set([...network].flatMap(({ nodes }) => nodes))].filter((n) => linesAt[n].length === 1);
    const isOpen = ends.some((n) => nodes[n].open);
    const heights = new Map(ends.map((n) => [n, nodes[n].open ? recall(linesAt[n][0].kind, ...nodes[n].point) : ground(...nodes[n].point)]));
    const highest = Math.max(...terrain.flat().filter((h) => !Number.isNaN(h)));
    // On level ground, as most in a city are, there is no need to look any further.
    if (!isOpen && !(highest - Math.min(...[...heights.values()].map((h) => h ?? Infinity)) > RISE_M)) return false;
    meets ??= meeting(inside());
    for (const n of ends)
      if (!nodes[n].open && meets(nodes[n].point)) {
        within.add(n);
        heights.set(n, recall(linesAt[n][0].kind, ...nodes[n].point));
      }
    const known = [...heights.values()].filter((h) => h !== undefined);
    if (known.length) {
      const top = Math.max(...known);
      let under = 0;
      members.forEach(({ line, samples, length }, m) => {
        const [from = top, to = top] = network.size > 1 ? [] : line.nodes.map((n) => heights.get(n));
        const share = terrain[m].filter((h, i) => h - (from + ((to - from) * samples[i].at) / length) > RISE_M).length / samples.length;
        under += share * length;
      });
      return under > (network.size > 1 ? length * UNDER_SHARE : 0);
    }
    return isOpen && length > LONG_M;
  };
  const left = lines.filter(({ kind }) => !isCoveredKind(kind));
  const seen = new Set<Line>();
  for (const first of covered) {
    if (seen.has(first)) continue;
    const network = new Set([first]);
    for (const { nodes } of network) for (const n of nodes) for (const line of linesAt[n]) network.add(line);
    for (const line of network) seen.add(line);
    if (isTunnel(network)) left.push(...network);
    // What stays on the ground has no ends to look after.
    else for (const { nodes: ends } of network) for (const n of ends) nodes[n].lines.clear();
  }
  return { lines: left, within };
}

/** Whether more than one of these tunnels is at a point: the end of one of them that lies at another. */
function meeting(tunnels: Point[][]) {
  const segments = new Grid<{ a: Point; b: Point; line: Point[] }>(CELL_M);
  for (const line of tunnels)
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1], line[i]];
      const n = Math.max(1, Math.ceil(distance(a, b) / CELL_M));
      for (let k = 0.5; k < n; k++) segments.add(a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n, { a, b, line });
    }
  return (p: Point) => new Set(segments.near(...p).flatMap(({ a, b, line }) => (closest(p, a, b).d < SNAP_M ? [line] : []))).size > 1;
}

/** The tunnels of {@link tunnelSteps}, in one go. */
export function buildTunnels(...input: Parameters<typeof tunnelSteps>): Tunnel[] {
  return finish(tunnelSteps(...input));
}

/**
 * Tunnels from the lines of the loaded tiles. The mirror image of a bridge: at its portals a tunnel lies on the ground,
 * between them it runs straight and gives way only downwards where the ground would not cover it. An end that is not
 * known, out of view in most cases, goes on level. So does the end of a gallery or of a passage in a station that lies at
 * another tunnel. A bridge that begins at its mouth does so on the ground as well: the deck leads right into the portal.
 */
export function* tunnelSteps(
  pieces: TunnelPiece[],
  ground: Ground,
  recall: Recall = () => undefined,
  ways: Road[] = [],
  inside: () => Point[][] = () => [],
  bridges: { points: Point[]; kind: BridgeKind }[] = [],
  /** Whether also those that need a rise above them are built where there is none. */
  all = false,
): Steps<Tunnel[]> {
  const joined = join(pieces);
  const { nodes } = joined;
  const { lines, within } = all ? { lines: joined.lines, within: new Set<number>() } : throughGround(joined, ground, recall, inside);
  yield;
  const tips = new Grid<{ p: Point; family?: string }>(SNAP_M * 2);
  if (lines.length) for (const { points, family } of ways) for (const p of [points[0], points[points.length - 1]]) tips.add(...p, { p, family });
  const heads = new Grid<{ p: Point; family: string }>(SIGHT);
  if (lines.length)
    for (const { points, kind } of bridges) for (const p of [points[0], points[points.length - 1]]) heads.add(...p, { p, family: familyOf(kind) });
  /** Ends at that of one bridge, which is on the ground there. At a junction of bridges the decks may be higher. */
  const atBridge = nodes.map(({ point, family, lines }) => {
    const meets = (p: Point) => distance(p, point) < SNAP_M;
    if (lines.size !== 1 || !heads.near(...point).some((t) => goesOnAs(family, t.family) && meets(t.p))) return false;
    const touches = (points: Point[]) => points.some((p, i) => i > 0 && closest(point, points[i - 1], p).d < SNAP_M);
    return bridges.filter(({ points, kind }) => goesOnAs(family, familyOf(kind)) && touches(points)).length === 1;
  });
  const isPortal = nodes.map(
    ({ point, family, lines, open }, n) =>
      lines.size === 1 &&
      !open &&
      !within.has(n) &&
      (atBridge[n] || tips.near(...point).some((t) => goesOnAs(family, t.family) && distance(t.p, point) < SNAP_M)),
  );
  const streets = new Grid<{ a: Point; b: Point; width: number }>(COVERED_M);
  if (isPortal.some(Boolean))
    for (const { points, width } of ways)
      for (let i = 1; width > 0 && i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]];
        const n = Math.ceil(distance(a, b) / COVERED_M);
        for (let k = 0; k < n; k++) streets.add(a[0] + ((b[0] - a[0]) * (k + 0.5)) / n, a[1] + ((b[1] - a[1]) * (k + 0.5)) / n, { a, b, width });
      }
  /** A portal ends before a street that crosses above. Where the ground is still too low for that it would stand on the street: none then. */
  const beforeStreet = (portal: Portal, line: number): Portal | undefined => {
    for (let i = 1; i < portal.length; i++) {
      const [before, { x, y, at, base, roof }] = [portal[i - 1], portal[i]];
      if (at < CLEAR_M) continue;
      const street = streets.near(x, y).find(({ a, b }) => crossing([before.x, before.y], [x, y], a, b) !== undefined);
      if (!street) continue;
      const covers = (s: TunnelStation) => (ground(s.x, s.y) ?? 0) - s.base;
      if (roof - covers({ x, y, at, base }) > OVER_STREET_M) return undefined;
      const end = portal.findIndex((s) => s.at >= Math.max(line, at - street.width / 2));
      return [...portal.slice(0, end), { ...portal[end], roof: covers(portal[end]) - BELOW_STREET_M }];
    }
    return portal;
  };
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
        if (goesOnAs(nodes[n].family, family) && (gap < SNAP_M || ahead > AHEAD * gap * d)) room = Math.min(room, gap - SIGHT);
      }
      let s = 0;
      while (s < room && (ground(...out(s)) ?? 0) - (ground(...out(s + COVER_STEP)) ?? 1e4) > FOOT_CLIMB * COVER_STEP) s += COVER_STEP;
      moved.set(n, s);
      if (!s) return;
      const foot = out(s);
      mouths.set(n, [at, out(s + widthOf(line) / 2)]);
      line.points = end ? [...points, foot] : [foot, ...points];
      line.pieces = end ? [...line.pieces, line.pieces[line.pieces.length - 1]] : [line.pieces[0], ...line.pieces];
      nodes[n].point = foot;
    });
  const kindAt = new Map<number, TunnelKind>();
  for (const { nodes, kind } of lines) for (const n of nodes) kindAt.set(n, kind);
  const given = nodes.map(({ point, open, lines }, n) => {
    if (lines.size !== 1 && !open) return undefined;
    return open || within.has(n) ? recall(kindAt.get(n)!, ...point) : ground(...point);
  });

  // The highest a tunnel may lie at each station: under the ground, from its portals on a slope down to there.
  const shapeOf = (line: Line) => {
    const stations = stationsAlong(line);
    const { at: length } = stations[stations.length - 1];
    const above = stations.map((s) => ground(s.x, s.y) ?? UNKNOWN);
    const most = stations.map((s, i) => {
      const depth = DEPTH_M * Math.max(1, -s.piece.layer);
      const away = Math.min(
        ...line.nodes.map((n, end) => (nodes[n].lines.size === 1 && !nodes[n].open && !within.has(n) ? (end ? length - s.at : s.at) : Infinity)),
      );
      return above[i] - Math.min(depth, away * DESCENT);
    });
    return { line, stations, length, above, most };
  };
  const shapes: ReturnType<typeof shapeOf>[] = [];
  for (let i = 0, asked = 0; i < lines.length; i++) {
    asked += shapes[shapes.push(shapeOf(lines[i])) - 1].stations.length;
    if (asked < STEP_STATIONS) continue;
    asked = 0;
    yield;
  }
  yield;
  const ceiling = nodes.map(() => UNKNOWN);
  for (const { line, most } of shapes) line.nodes.forEach((n, end) => (ceiling[n] = Math.min(ceiling[n], most[end ? most.length - 1 : 0])));

  const links = nodes.map(() => [] as { to: number; weight: number }[]);
  for (const { line, length } of shapes)
    for (const [n, to] of [line.nodes, [line.nodes[1], line.nodes[0]]]) links[n].push({ to, weight: (line.ramp ? 1e-3 : 1) / Math.max(1, length) });
  const heights = given.map((h) => h ?? NaN);
  const settled = nodes.map(() => false);
  const seen = new Set<number>();
  for (let start = 0; start < nodes.length; start++) {
    if (!links[start].length || seen.has(start)) continue;
    const members = new Set([start]);
    for (const n of members) for (const { to } of links[n]) members.add(to);
    for (const n of members) seen.add(n);
    const known = [...members].filter((n) => given[n] !== undefined);
    const free = [...members].filter((n) => given[n] === undefined);
    // Nothing known: level, where the ground covers all of it.
    const lowest = () => {
      const low = Math.min(...shapes.filter(({ line }) => members.has(line.nodes[0])).flatMap(({ most }) => most));
      // No heights have loaded at all: MapLibre draws the terrain at 0 then.
      return low > HIGHEST ? low - UNKNOWN : low;
    };
    const level = known.length ? known.reduce((sum, n) => sum + given[n]!, 0) / known.length : lowest();
    for (const n of members) settled[n] = known.length > 0 && free.every((f) => links[f].length > 1 && !nodes[f].open);
    for (const n of free) heights[n] = Math.min(level, ceiling[n]);
    if (known.length)
      for (let round = 0, change = 1; round < 500 && change > 0.01; round++) {
        change = 0;
        if (round % STEP_ROUNDS === STEP_ROUNDS - 1) yield;
        for (const n of free) {
          const total = links[n].reduce((sum, l) => sum + l.weight, 0);
          const next = Math.min(ceiling[n], links[n].reduce((sum, l) => sum + l.weight * heights[l.to], 0) / total);
          change = Math.max(change, Math.abs(next - heights[n]));
          heights[n] = next;
        }
      }
  }

  yield;
  const tunnelOf = ({ line, stations, above, most }: (typeof shapes)[number]): Tunnel => {
    const last = stations.length - 1;
    const [start, end] = line.nodes.map((n) => heights[n]);
    const base = tightOver(
      stations.map((s) => s.at),
      most.map((h, i) => -(i === 0 ? start : i === last ? end : h)),
    );
    const along = stations.map(({ x, y, at }, i) => ({ x, y, at, base: -base[i], ground: above[i] }));
    const portals = ([0, 1] as const).flatMap((k) => {
      if (!isPortal[line.nodes[k]]) return [];
      const covered = atBridge[line.nodes[k]] ? 0 : (moved.get(line.nodes[k]) ?? 0) + widthOf(line) / 2;
      const portal = portalOf(
        k ? [...along].reverse().map((s) => ({ ...s, at: along[last].at - s.at })) : along,
        PORTAL_HEIGHTS[line.kind] + 1,
        covered,
        ground,
      );
      const clear = portal && beforeStreet(portal, covered);
      return clear ? [clear] : [];
    });
    return {
      kind: line.kind,
      ramp: line.ramp,
      stations: along,
      looks: stations.slice(1).map(({ piece }) => piece),
      portals,
      mouths: line.nodes.flatMap((n) => (mouths.has(n) ? [mouths.get(n)!] : [])),
      open: [nodes[line.nodes[0]].open, nodes[line.nodes[1]].open],
      settled: line.nodes.every((n) => settled[n]),
    };
  };
  const tunnels: Tunnel[] = [];
  let made = 0;
  for (const shape of shapes) {
    tunnels.push(tunnelOf(shape));
    if ((made += shape.stations.length) < STEP_STATIONS * 4) continue;
    made = 0;
    yield;
  }
  return tunnels;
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
