import { finish, type Steps } from "../mesh";
import { approaches } from "./approaches";
import { NARROW_M, shipRoom } from "./fairways";
import { joinDecks, type OutlinesAt } from "./groups";
import { type Climb, FOOT_M, joinFlights, PATH_GRADE, reachable, SAME_M, STEEPEST_STEPS, STEPS_GRADE } from "./stairs";
import { shapeRuns } from "./structures";
import { BRIDGE_PROFILES, type BridgeKind, type BridgeProfile, type BridgePiece, type BridgeStructure, type Ground, type Point, type Road } from "./types";

/** Ends this close (m) are the same point: tile coordinates are rounded, differently on both sides of a tile edge. */
export const SNAP_M = 1.5;
/** Distance (m) between two stations along a bridge. */
const STATION_M = 8;
/** A bridge over another one: from deck to deck (m). */
const STACK_M = 7;
/**
 * In a knot of ramps a bridge can cross another one that is joined to it, over several others: it would lift that one
 * with it, and both would rise for ever. What crosses a deck heeds only so much (m) of what that has risen since all lay
 * over each other for the first time.
 */
const RISE_AGAIN_M = 3.5;
/** The lower deck of a bridge with two hangs this far under the upper one (m). */
const LOWER_DECK_M = 6;
/** Bridges that share a junction only cross farther away from it than this (m). */
const TOUCH_M = 25;
/** Ends this close (m) lie side by side: two bridges that start there are one surface until they part. */
const BESIDE_M = 8;
/** A bridge climbs no steeper than this towards one it has to cross, where the junction before it can be higher. */
const MAX_GRADE = 0.06;
/** The steepest a bridge gets off an abutment to clear what it crosses (m per m); beyond that it passes too low. */
const STEEPEST = 0.12;
/** For ships a city railway climbs like this (m per m): it may well be the lower deck of a road. */
const CITY_RAIL_GRADE = 0.03;
/** Gap (m) between the deck of a road and a path that still belongs to its bridge. */
export const BESIDE_DECK_M = 4;
/** Between two stations the deck a path lies beside gets this much (m) higher or lower beyond its grade: more is another deck. */
const DECK_STEP_M = 4;
/** Over water or nothing at all the deck rises only this much (m per m) towards its clearance: nothing would pass under a hump. */
const LEVEL_GRADE = 0.015;
/** Where the terrain differs by this much (m) between the ends of steps, it explains them. */
const STEPS_ON_SLOPE_M = 2;
/** A path that would have to drop by more than this (m) at the side of a bridge leads into a building. */
const STUB_ABOVE_M = 1.5;
/** How little a ramp bends the bridge it joins. */
const RAMP_WEIGHT = 1e-3;
/** What belongs to a stair tower is no longer than this (m). */
const LANDING_M = 15;
/** Between two bridges a way does not come down to the ground for a stretch as short as this (m). */
const ISLAND_M = 16;
/** The two ends of a line that a tile cuts point away from each other like this (cosine). */
const STRAIGHT = 0.98;
/** Bridges that leave a common end like this (cosine) run side by side. */
const SAME_WAY = 0.9;
/** ... and where a way on the ground goes on at that end, up to this much apart they both end there. */
const FORK = 0.5;
/** Over this length (m) behind the approach the deck gets to its full distance from the terrain. */
const RISE_M = 10;
/** The deck of a track or path does not look like the ground: it comes out of the terrain within this length (m), or the terrain would fray its end. */
const EMERGE_M = 4;
/** Between two crossings a network of bridges comes down no steeper than this (m per m), so that only the crossing itself stands out. */
const DESCENT: Record<Family, number> = { track: 0.02, road: 0.03, path: 0.06 };
/** Two bridges that meet within reach of a crossing get apart by no more than this (m per m) on the way there ... */
const PARTING: Record<Family, number> = { track: 0.035, road: 0.06, path: 0.12 };
const partingOf = ({ kind }: { kind: BridgeKind }) => (kind === "steps" ? STEPS_GRADE : PARTING[familyOf(kind)]);
/** ... and if that is less than this (m), they do not cross but join: tracks at a switch, whatever their `layer` says. */
const LEAST_STACK_M = 3;
/** The ground that a clearance counts from is the lower one within this distance (m) along the bridge: the terrain may show banks, or the bridge itself. */
const LOW_GROUND_M = 150;
const LOW_GROUND_SHARE = 0.25;
/** A long bridge with no road below it is over water and stands higher, by 1 m per this many, up to so much (m). */
const LONG_M = 500;
const LONG_PER_M = 250;
const LONG_MOST_M = 6;
/** What lies low over the ground or the water, whatever the kind of road: its clearance (m). */
const LOW: Partial<Record<BridgeStructure, number>> = { boardwalk: 1, clapper: 1.2, floating: 1.5, "simple-suspension": 2.5 };
/** The deck stays this far (m) above the terrain between its ends. */
const DECK_ABOVE_GROUND_M = 0.3;

export interface Station {
  x: number;
  y: number;
  /** Distance from the start of the bridge. */
  at: number;
  ground: number;
  /** The OSM `layer` of the stretch up to here. */
  layer: number;
  /** How that stretch is built, if the tiles tell. */
  structure?: BridgeStructure;
  /** Height of the deck that comes from the terrain, so it moves with the terrain's exaggeration. */
  base: number;
  /** Height on top of `base` that does not: the camber over flat ground. */
  camber: number;
  /** The outlines of bridges it lies in, once somebody has asked. */
  outlines?: readonly (string | number)[];
  /** The main way of the bridge that carries this one too, if it is not that itself: they share their height and piers. */
  host?: Bridge;
}

/** A bridge between two abutments, or between an abutment and a junction. */
export interface Bridge {
  /** How many times as wide as elsewhere the deck gets towards its start / end, to meet a road that is drawn wider on the ground. */
  flare?: [start: number, end: number];
  kind: BridgeKind;
  ramp: boolean;
  width: number;
  length: number;
  stations: Station[];
  /** Whether it goes along with the deck of another bridge and stands on nothing itself. */
  carried: boolean;
  /** Whether the start / the end stands on the ground, on an abutment. */
  abutment: [start: boolean, end: boolean];
  /** Whether it goes on beyond the start / the end in a tile that has not loaded. */
  open: [start: boolean, end: boolean];
  /** How far (m) the deck goes along the ground beyond the start / the end of the bridge itself, up to the abutment. */
  approach: [start: number, end: number];
  /** Whether the heights rest on something known at both ends, not on a guess for what has not loaded. */
  settled: boolean;
  /** Whether the terrain tells nothing of its height, which is that of the clearance it needs. */
  assumed: boolean;
}

/** The height of the deck at a point where a line is cut, if known from before. */
export type Recall = (kind: BridgeKind, x: number, y: number) => number | undefined;

interface Edge {
  points: Point[];
  /** The OSM `layer` of every segment. */
  layers: number[];
  /** ... and how it is built. */
  structures: (BridgeStructure | undefined)[];
  kind: BridgeKind;
  ramp: boolean;
  nodes: [number, number];
  /** Of stairs: the level stretches between their flights. */
  landings?: Point[][];
  /** Whether it is a flight of a stair tower or a landing between two. */
  inTower?: boolean;
}

/** A bridge from one node to another, as seen from the first. */
interface Link {
  to: number;
  weight: number;
  length: number;
  /** How far (m) it comes down from a height that one of its ends needs. */
  descent: number;
  /** ... and how far at most, see PARTING. */
  drop: number;
}

export type Family = "road" | "track" | "path";
/** Roads, tracks and paths join only their own, even where they end side by side. */
export const familyOf = (kind: BridgeKind): Family => {
  const { surface } = BRIDGE_PROFILES[kind];
  return surface === "ballast" ? "track" : surface === "path" ? "path" : "road";
};

export const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const lengthOf = (points: Point[]) => points.reduce((sum, p, i) => (i ? sum + distance(points[i - 1], p) : 0), 0);

/** Finds things by place: `near` gives everything added within one cell around a point. */
export class Grid<T> {
  private readonly cells = new Map<number, T[]>();
  /** What `near` found around a cell, until something is added there: the same cell is asked many times over. */
  private readonly found = new Map<number, T[]>();
  constructor(private readonly size: number) {}
  add(x: number, y: number, item: T) {
    const cx = Math.floor(x / this.size);
    const cy = Math.floor(y / this.size);
    const key = this.key(cx, cy);
    const cell = this.cells.get(key);
    if (cell) cell.push(item);
    else this.cells.set(key, [item]);
    if (this.found.size) for (let i = cx - 1; i <= cx + 1; i++) for (let j = cy - 1; j <= cy + 1; j++) this.found.delete(this.key(i, j));
  }
  /** One number per cell: a string per lookup would cost more than all the rest. */
  private key(cx: number, cy: number) {
    return cx * 0x4000000 + cy;
  }
  /** Not to be changed by the caller. */
  near(x: number, y: number): readonly T[] {
    const cx = Math.floor(x / this.size);
    const cy = Math.floor(y / this.size);
    const key = this.key(cx, cy);
    let found = this.found.get(key);
    if (found) return found;
    found = [];
    for (let i = cx - 1; i <= cx + 1; i++)
      for (let j = cy - 1; j <= cy + 1; j++) {
        const cell = this.cells.get(this.key(i, j));
        if (cell) for (const item of cell) found.push(item);
      }
    this.found.set(key, found);
    return found;
  }
}

/** The point of the segment a–b closest to p, as a fraction of the segment, and its distance. */
export function closest(p: Point, a: Point, b: Point): { t: number; d: number } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return { t, d: Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]) };
}

/** {@link closest} for what has a place, undefined if it is farther than `most`: asked for all that lies around, so nothing is made for the others. */
export function closestWithin(p: Place, a: Place, b: Place, most: number): { t: number; d: number } | undefined {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  const x = a.x + t * dx - p.x;
  const y = a.y + t * dy - p.y;
  // A little more than that, for the rounding.
  return x * x + y * y > most * most * 1.000001 ? undefined : { t, d: Math.hypot(x, y) };
}
interface Place {
  x: number;
  y: number;
}

/** Cuts the pieces where another piece ends on them, so that a ramp leaving a bridge shares a point with it. */
function splitAtJunctions(pieces: BridgePiece[]): BridgePiece[] {
  const size = 50;
  const ends = new Grid<{ p: Point; to: Point; family: string; kind: BridgeKind; layer: number; cut: boolean }>(size);
  for (const { points, kind, layer = 0, cut } of pieces)
    [points, [...points].reverse()].forEach((line, i) =>
      ends.add(...line[0], { p: line[0], to: line[1], family: familyOf(kind), kind, layer, cut: !!cut?.[i] }),
    );
  /** Whether all that ends at a point goes straight on there on another layer: a bridge above or below that the edge of a tile cuts right here. */
  const passes = (p: Point, { kind, layer = 0 }: BridgePiece) => {
    const here = ends.near(...p).filter((end) => end.family === familyOf(kind) && distance(end.p, p) < SNAP_M);
    const goesOn = (a: (typeof here)[number]) =>
      here.some((b) => {
        if (b === a || b.kind !== a.kind || b.layer !== a.layer) return false;
        const [u, v] = [a, b].map(({ p, to }) => [(to[0] - p[0]) / distance(p, to), (to[1] - p[1]) / distance(p, to)]);
        return u[0] * v[0] + u[1] * v[1] < -STRAIGHT;
      });
    return here.every((end) => end.cut && end.layer !== layer && goesOn(end));
  };
  return pieces.flatMap((piece) => {
    const { points } = piece;
    const first = points[0];
    const last = points[points.length - 1];
    const out: Point[][] = [[first]];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      const cuts: { t: number; p: Point }[] = [];
      const steps = Math.ceil(distance(a, b) / size) || 1;
      const seen = new Set<Point>();
      for (let s = 0; s <= steps; s++) {
        for (const { p, family } of ends.near(a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps)) {
          if (seen.has(p) || family !== familyOf(piece.kind)) continue;
          seen.add(p);
          if (distance(p, first) < SNAP_M || distance(p, last) < SNAP_M) continue;
          const { t, d } = closest(p, a, b);
          if (d < SNAP_M / 2 && !passes(p, piece)) cuts.push({ t, p });
        }
      }
      for (const { p } of cuts.sort((m, n) => m.t - n.t)) {
        const line = out[out.length - 1];
        if (line.length === 1 && distance(line[0], p) < SNAP_M) continue;
        line.push(p);
        out.push([p]);
      }
      const line = out[out.length - 1];
      if (distance(line[line.length - 1], b) > 0.01) line.push(b);
    }
    const lines = out.filter((line) => line.length > 1);
    return lines.map((line, i) => ({
      ...piece,
      points: line,
      open: [i === 0 && !!piece.open?.[0], i === lines.length - 1 && !!piece.open?.[1]] as [boolean, boolean],
      meets: piece.meets && [i === 0 ? piece.meets[0] : undefined, i === lines.length - 1 ? piece.meets[1] : undefined],
    }));
  });
}

/** The least height over `min` that is nowhere concave upwards: a string pulled tight over the ground between two ends. */
export function tightOver(at: number[], min: number[]): number[] {
  const hull: number[] = [];
  for (let i = 0; i < at.length; i++) {
    while (hull.length > 1) {
      const [a, b] = [hull[hull.length - 2], hull[hull.length - 1]];
      if ((min[b] - min[a]) * (at[i] - at[a]) > (min[i] - min[a]) * (at[b] - at[a])) break;
      hull.pop();
    }
    hull.push(i);
  }
  let k = 0;
  return at.map((s, i) => {
    while (k < hull.length - 2 && at[hull[k + 1]] < s) k++;
    const a = hull[k];
    const b = hull[k + 1] ?? a;
    return i === a || at[b] === at[a] ? min[a] : min[a] + ((min[b] - min[a]) * (s - at[a])) / (at[b] - at[a]);
  });
}

/**
 * Bridges from the lines of the loaded tiles. A bridge comes in pieces: tiles cut it at their edges, OSM wherever a tag
 * changes, and ramps join it. Only an end no other piece shares is an abutment and stands on the ground; the heights
 * in between follow from the abutments, like a bar held at its ends, so a pier never pulls the deck down to it.
 */
export function buildBridges(...input: Parameters<typeof bridgeSteps>): Bridge[] {
  return finish(bridgeSteps(...input));
}

/** {@link buildBridges} in steps. `ships` tells whether a point lies in water that ships may use. */
export function* bridgeSteps(
  input: BridgePiece[],
  ground: Ground,
  recall: Recall = () => undefined,
  ways: Road[] = [],
  ships: (p: Point) => boolean = () => false,
  outlinesAt: OutlinesAt = () => [],
  /** Tunnels above the ground: a bridge leads into a building there, too. */
  passages: Road[] = [],
): Steps<Bridge[]> {
  const pieces = joinFlights(
    splitAtJunctions(input.filter((p) => p.points.length > 1 && lengthOf(p.points) > (p.kind === "path" || p.kind === "steps" ? 0 : 0.5))),
  ).filter((p) => lengthOf(p.points) > 0.5);
  yield;

  // Nodes: the ends, those within SNAP_M as one.
  const nodes: { point: Point; family: string; edges: Set<number>; open: boolean; meets?: number }[] = [];
  const grid = new Grid<{ n: number; at: Point }>(SNAP_M * 2);
  const newNode = (p: Point, family: string) => {
    grid.add(p[0], p[1], { n: nodes.length, at: p });
    return nodes.push({ point: p, family, edges: new Set(), open: false }) - 1;
  };
  const nodeAt = (p: Point, family: string) => nearestNode(p, family)?.n ?? newNode(p, family);
  const nearestNode = (p: Point, family: string) => {
    let nearest: { n: number; d: number } | undefined;
    for (const { n, at } of grid.near(p[0], p[1])) {
      const d = distance(at, p);
      if (nodes[n].family === family && d < Math.min(SNAP_M, nearest?.d ?? Infinity)) nearest = { n, d };
    }
    return nearest;
  };
  // First the points that pieces share: ends that a tile cuts side by side go on each in their own line, and no end of a
  // short flight of steps takes the node at its other end.
  const shared = new Grid<{ p: Point; family: string }>(SAME_M);
  for (const { points, kind } of pieces) {
    const family = familyOf(kind);
    for (const p of [points[0], points[points.length - 1]]) {
      if (shared.near(...p).some((q) => q.family === family && distance(p, q.p) < SAME_M) && !((nearestNode(p, family)?.d ?? Infinity) < SAME_M))
        newNode(p, family);
      shared.add(...p, { p, family });
    }
  }
  /**
   * The nodes at both ends of a piece. Flights of stairs and what lies between them can be shorter than SNAP_M: there the
   * nearest node counts, and the end farther from it gets one of its own.
   */
  const nodesOf = (points: Point[], kind: BridgeKind): [number, number] => {
    const family = familyOf(kind);
    const both = [points[0], points[points.length - 1]] as const;
    if (family !== "path" || distance(...both) < SAME_M) return [nodeAt(both[0], family), nodeAt(both[1], family)];
    const found = both.map((p) => nearestNode(p, family));
    if (found[0] && found[0].n === found[1]?.n) found[+(found[1].d > found[0].d)] = undefined;
    return both.map((p, i) => found[i]?.n ?? newNode(p, family)) as [number, number];
  };
  const edges: (Edge | null)[] = [];
  const ringEnds = new Set<number>();
  for (const { points, kind, ramp, layer, structure, open, meets, landings } of pieces) {
    const ends = nodesOf(points, kind);
    if (ends[0] === ends[1] && lengthOf(points) < SNAP_M * 2) {
      // Too short to be a bridge, but what meets at its other end meets here.
      for (const p of [points[0], points[points.length - 1]]) if (distance(p, nodes[ends[0]].point) > 0.01) grid.add(p[0], p[1], { n: ends[0], at: p });
      continue;
    }
    if (ends[0] === ends[1]) ringEnds.add(ends[0]);
    ends.forEach((n, i) => {
      nodes[n].edges.add(edges.length);
      nodes[n].open ||= !!open?.[i];
      nodes[n].meets ??= meets?.[i];
    });
    const all = <T>(value: T) => points.slice(1).map(() => value);
    edges.push({ points, layers: all(layer ?? 0), structures: all(structure), kind, ramp: !!ramp, nodes: ends, landings });
  }

  yield;
  // Bridges side by side that meet at their end, as tracks at a switch: each has an end of its own, or neither would go on to the bank.
  const tips = new Grid<{ p: Point; family?: string; indoor: boolean }>(SNAP_M);
  for (const { points, family, look } of ways) {
    // A corridor above the ground: the bridge leads into an upper floor.
    const indoor = look?.properties.subtype === "corridor" && Number(look.properties.layer ?? 0) > 0;
    for (const p of [points[0], points[points.length - 1]]) tips.add(...p, { p, family, indoor });
  }
  nodes.forEach((node, n) => {
    if (node.edges.size < 2 || node.open || ringEnds.has(n) || node.meets !== undefined) return;
    const away = [...node.edges].map((i) => {
      const { points, nodes } = edges[i]!;
      const [a, b] = nodes[0] === n ? points : [points[points.length - 1], points[points.length - 2]];
      const d = distance(a, b) || 1;
      return [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
    });
    const goesOn = tips.near(...node.point).some(({ p, family }) => family === node.family && distance(p, node.point) < SNAP_M);
    const apart = goesOn ? FORK : SAME_WAY;
    if (away.some(([x, y], i) => away.some(([u, v], j) => j < i && x * u + y * v < apart))) return;
    for (const i of [...node.edges].slice(1)) {
      node.edges.delete(i);
      const { nodes: own } = edges[i]!;
      own[own[0] === n ? 0 : 1] = nodes.push({ ...node, edges: new Set([i]) }) - 1;
    }
  });

  // The flights of a stair tower lie above each other, in the plan on one line: each has a landing of its own at its end.
  nodes.slice().forEach((node, n) => {
    if (node.family !== "path" || node.edges.size < 3 || node.meets !== undefined) return;
    /** The layer of a piece and its direction here, the highest first. */
    const ends = [...node.edges].map((i) => {
      const { nodes: own, points, layers, kind } = edges[i]!;
      const atStart = own[0] === n;
      const [from, to] = atStart ? points : [points[points.length - 1], points[points.length - 2]];
      return {
        i,
        layer: atStart ? layers[0] : layers[layers.length - 1],
        dir: [(to[0] - from[0]) / distance(from, to), (to[1] - from[1]) / distance(from, to)],
        isFlight: kind === "steps",
      };
    });
    ends.sort((a, b) => b.layer - a.layer);
    const [flights, landings] = [ends.filter((e) => e.isFlight), ends.filter((e) => !e.isFlight)];
    const isAbove = flights.every(
      ({ layer, dir }, k) => !k || (layer < flights[k - 1].layer && dir[0] * flights[0].dir[0] + dir[1] * flights[0].dir[1] > STRAIGHT),
    );
    // The lowest flight may begin on the ground.
    if (flights.length < 2 || !isAbove || (landings.length !== flights.length && landings.length !== flights.length - 1)) return;
    for (const { i } of ends) edges[i]!.inTower = lengthOf(edges[i]!.points) < LANDING_M;
    flights.forEach((flight, k) => {
      if (!k) return;
      const own = [flight, landings[k]].filter(Boolean).map(({ i }) => i);
      const at = nodes.push({ ...node, edges: new Set(own) }) - 1;
      for (const i of own) {
        node.edges.delete(i);
        const { nodes: ends } = edges[i]!;
        ends[ends[0] === n ? 0 : 1] = at;
      }
    });
  });

  // Two pieces of the same kind that only meet each other are one bridge.
  nodes.forEach((node, n) => {
    if (node.edges.size !== 2 || ringEnds.has(n) || node.meets !== undefined) return;
    const [i, j] = [...node.edges];
    const a = edges[i]!;
    const b = edges[j]!;
    if (a.kind !== b.kind || a.ramp !== b.ramp) return;
    const other = (e: Edge) => (e.nodes[0] === n ? e.nodes[1] : e.nodes[0]);
    const [from, to] = [other(a), other(b)];
    if (from === to) return; // two ways between the same points: a ring, not a line
    const oriented = (e: Edge, forward: boolean) =>
      forward ? e : { points: [...e.points].reverse(), layers: [...e.layers].reverse(), structures: [...e.structures].reverse() };
    const head = oriented(a, a.nodes[1] === n);
    const tail = oriented(b, b.nodes[0] === n);
    edges[i] = {
      ...a,
      points: [...head.points, ...tail.points.slice(1)],
      layers: [...head.layers, ...tail.layers],
      structures: [...head.structures, ...tail.structures],
      nodes: [from, to],
      landings: a.landings || b.landings ? [...(a.landings ?? []), ...(b.landings ?? [])] : undefined,
    };
    edges[j] = null;
    nodes[to].edges.delete(j);
    nodes[to].edges.add(i);
    node.edges.clear();
  });

  const live = edges.filter((e): e is Edge => !!e);
  yield;
  /** Ends where a way goes on over the ground. */
  const goesOn = nodes.map(
    ({ point, family, edges }) => edges.size === 1 && tips.near(...point).some((tip) => tip.family === family && distance(tip.p, point) < SNAP_M),
  );
  /** Ends that lead off the bridge into a building or a lift, not down to the ground. */
  const indoors = new Set<number>();
  const into = new Grid<{ p: Point; family?: string }>(SNAP_M);
  for (const { points, family } of passages) for (const p of [points[0], points[points.length - 1]]) into.add(...p, { p, family });
  nodes.forEach(({ point, family, edges, open, meets }, n) => {
    if (edges.size !== 1 || open || meets !== undefined) return;
    if (into.near(...point).some((end) => end.family === family && distance(end.p, point) < SNAP_M)) return void indoors.add(n);
    if (family !== "path") return;
    const on = tips.near(...point).filter((tip) => tip.family === family && distance(tip.p, point) < SNAP_M);
    if (on.length && on.every(({ indoor }) => indoor)) indoors.add(n);
  });
  // How high the building is, only the other ends tell.
  for (const start of [...indoors]) {
    const members = new Set([start]);
    for (const n of members) for (const i of nodes[n].edges) for (const m of edges[i]!.nodes) members.add(m);
    if (![...members].some((n) => !indoors.has(n) && (nodes[n].edges.size === 1 || nodes[n].meets !== undefined))) indoors.delete(start);
  }
  const approach = extend(live, nodes, ways, ground, indoors);
  joinAcross(live, nodes, approach);
  yield;
  const lengths = live.map((e) => lengthOf(e.points));
  /** Of stairs with landings: how far one has gone up the flights at each station. */
  const climbs = live.map((e) => climbAlong(e));
  const links = nodes.map((): Link[] => []);
  live.forEach((e, i) => {
    const weight = (e.ramp || e.kind === "steps" ? RAMP_WEIGHT : 1) / Math.max(lengths[i], 1);
    const drop = lengths[i] * partingOf(e);
    const link = { weight, length: lengths[i], descent: e.kind === "steps" ? drop : lengths[i] * (e.ramp ? MAX_GRADE : DESCENT[familyOf(e.kind)]), drop };
    links[e.nodes[0]].push({ ...link, to: e.nodes[1] });
    links[e.nodes[1]].push({ ...link, to: e.nodes[0] });
  });
  const kindAt = new Map<number, BridgeKind>();
  for (const e of live) for (const n of e.nodes) kindAt.set(n, e.kind);
  const groundAt = nodes.map((node, n) => (links[n].length ? ground(...node.point) : undefined));
  const given = nodes.map((node, n) => {
    if (node.meets !== undefined) return node.meets;
    if (links[n].length !== 1 || indoors.has(n)) return undefined;
    return node.open || groundAt[n] === undefined ? recall(kindAt.get(n)!, ...node.point) : groundAt[n];
  });
  const least = groundAt.map((g) => (g ?? -1e4) + DECK_ABOVE_GROUND_M);
  // A path that passes under another bridge stays down.
  const passesUnder = (path: Edge) =>
    live.some(
      (other) =>
        familyOf(other.kind) !== "path" &&
        other.points.some(
          (d, j) =>
            j > 0 &&
            path.points.some((b, i) => {
              if (!i || path.layers[i - 1] >= other.layers[j - 1]) return false;
              return crossing(path.points[i - 1], b, other.points[j - 1], d) !== undefined;
            }),
        ),
    );
  // Stairs up to a path's bridge: over flat ground they tell how high it is, as far as their length allows.
  let most: number[] | undefined;
  if (live.some(({ kind }) => kind === "steps")) {
    const own = links.map((all, n) => (nodes[n].family === "path" ? all : []));
    const loose = own.flatMap((all, n) =>
      all.length === 1 && !indoors.has(n) && !nodes[n].open && nodes[n].meets === undefined && groundAt[n] !== undefined ? [n] : [],
    );
    const flights = nodes.map((): number[] => []);
    live.forEach(({ kind, nodes: [a, b] }) => kind === "steps" && (flights[a].push(b), flights[b].push(a)));
    const reach = (steps: number, from = loose) => {
      const up = nodes.map((): Climb[] => []);
      live.forEach(({ kind, nodes: [a, b] }, i) => {
        if (familyOf(kind) !== "path") return;
        const height = kind === "steps" ? (climbs[i]?.slice(-1)[0] ?? lengths[i]) * steps : lengths[i] * PATH_GRADE;
        // On a slope it goes up with the terrain, and that much more.
        const slope = (groundAt[b] ?? 0) - (groundAt[a] ?? 0);
        up[a].push({ to: b, up: height + Math.max(0, slope) });
        up[b].push({ to: a, up: height + Math.max(0, -slope) });
      });
      return reachable(
        up,
        from.map((n) => [n, groundAt[n]!]),
      );
    };
    const { clearance } = BRIDGE_PROFILES.path;
    // A short path off the side of a bridge that its stairs take higher than this path could come down.
    const stubs = loose.filter((n) => kindAt.get(n) === "path" && own[n][0].length <= FOOT_M && own[own[n][0].to].length > 2);
    if (stubs.length) {
      const others = loose.filter((n) => !stubs.includes(n));
      const byStairs = reach(STEPS_GRADE, others);
      for (const n of stubs) {
        const [{ to, length }] = own[n];
        const ground = groundAt[to];
        if (ground === undefined || byStairs[to] === Infinity || own[to].filter((l) => !stubs.includes(l.to)).length < 2) continue;
        if (Math.min(ground + clearance, byStairs[to]) - length * PATH_GRADE > groundAt[n]! + STUB_ABOVE_M) indoors.add(n);
      }
      for (const n of stubs) {
        if (!indoors.has(n)) continue;
        given[n] = undefined;
        loose.splice(loose.indexOf(n), 1);
      }
    }
    // Not higher than the ways up from the ground get, unless the terrain holds the bridge up.
    const { heights: held } = solveHeights(own, given, least, undefined, indoors);
    most = reach(STEEPEST_STEPS).map((height, n) => Math.max(height, held[n], least[n]));
    reach(STEPS_GRADE).forEach((height, n) => {
      const to = groundAt[n];
      if (own[n].length < 2 || to === undefined || height === Infinity) return;
      // Within a stair tower nothing passes below but its own flights.
      if ([...nodes[n].edges].every((i) => edges[i]!.inTower)) return;
      const feet = flights[n].flatMap((m) => (Math.abs((groundAt[m] ?? Infinity) - to) <= STEPS_ON_SLOPE_M ? [groundAt[m]!] : []));
      if (!feet.length || live.some((path) => path.kind === "path" && path.nodes.includes(n) && passesUnder(path))) return;
      least[n] = Math.min(most![n], Math.max(least[n], Math.min(height, Math.max(...feet) + clearance)));
    });
  }
  const { heights: level } = solveHeights(links, given, least, most, indoors);

  const bridges = live.map((edge, i): Bridge => {
    const profile: BridgeProfile = BRIDGE_PROFILES[edge.kind];
    const stations = stationsAlong(edge).map((s) => ({ ...s, ground: ground(s.x, s.y), base: 0, camber: 0 }));
    // Where no terrain has loaded, nothing is known to keep clear of: the ground of the nearest station that has some.
    const known = stations.filter((s) => s.ground !== undefined);
    return {
      kind: edge.kind,
      ramp: edge.ramp,
      carried: false,
      width: (edge.ramp && profile.ramp?.width) || profile.width,
      length: lengths[i],
      stations: stations.map((s) => ({
        ...s,
        ground: s.ground ?? known.reduce((best, k) => (Math.abs(k.at - s.at) < Math.abs(best.at - s.at) ? k : best), known[0])?.ground ?? level[edge.nodes[0]],
      })),
      abutment: edge.nodes.map((n) => links[n].length === 1 && !indoors.has(n) && !nodes[n].open && nodes[n].meets === undefined) as [boolean, boolean],
      open: edge.nodes.map((n) => nodes[n].open) as [boolean, boolean],
      approach: approach[i],
      settled: false,
      assumed: false,
    };
  });
  yield;
  const ends = live.map((e) => e.nodes);
  /** Ends on the ground or on the deck of a landmark: they stay. */
  const isHeld = (n: number) => (links[n].length === 1 && !nodes[n].open && !indoors.has(n)) || nodes[n].meets !== undefined;
  const floors: Floors = new Map();
  const overWays = crossesWays(bridges, ways);
  yield;
  const clearances = clearancesOf(
    bridges,
    ends,
    links,
    overWays,
    nodes.map(({ open }) => open),
    given,
    ships,
  );
  yield;
  clearances.forEach(({ stations, nodes: own }, b) => {
    if (!stations) return;
    ends[b].forEach((n, end) => (least[n] = Math.max(least[n], own[end])));
  });
  let { heights, settled } = solveHeights(links, given, least, most, indoors);
  bridges.forEach((bridge, b) => (bridge.settled = ends[b].every((n) => settled[n])));
  const apart = partings(ends, links, bridges);
  const raise = new Map<number, number>();
  /**
   * Junctions that had to rise more than once. In a knot of ramps and stairs a bridge can cross another one it is joined
   * to: if that one came along gently every time, the two would lift each other for ever.
   */
  const again = new Set<number>();
  let first: Map<Station, number> | undefined;
  for (let round = 0; ; round++) {
    const { needs, late } = yield* shapeDecks(bridges, ends, heights, floors, overWays, clearances, apart, climbs, first);
    // All decks lie over each other once, before the junctions drag each other up.
    if (!first && !(late && round === 0)) first = new Map(bridges.flatMap(({ stations }) => stations.map((s) => [s, s.base] as const)));
    // A junction close to a crossing has to be high enough itself, or the bridge could not get up there in time.
    let raised = late;
    for (const [n, need] of needs) {
      const abutment = isHeld(n);
      if (abutment || need <= heights[n] + 0.05) continue;
      if (given[n] !== undefined) given[n] = need;
      if (raise.has(n)) again.add(n);
      raise.set(n, need);
      raised = true;
    }
    if (!raised || round === 10) break;
    heights = raiseAround(links, heights, raise, isHeld, again);
  }
  const tower = new Set(bridges.filter((_, i) => live[i].inTower));
  /** Tracks and paths that come over the ground from under the deck of a road: they pass below it. And the landings of stair towers beside it. */
  const under = new Set(tower);
  // Tracks and paths that begin on or beside the deck of a road begin at its height.
  if (bridges.some((b) => sharesDeck(b.kind))) {
    const deckAt = roadDecks(bridges);
    /** Ends on such a deck. */
    const onDeck = new Set<number>();
    /** At a junction right after the deck: as high as one gets from there. */
    const closeBy = (bridge: Bridge, end: Station) => {
      const on = bridge.stations.filter((s) => s !== end && Math.abs(s.at - end.at) < STATION_M).map((s) => ({ s, deck: deckAt(bridge.kind, s) }));
      const last = on.filter(({ deck }) => deck).sort((a, b) => Math.abs(a.s.at - end.at) - Math.abs(b.s.at - end.at))[0];
      if (!last) return undefined;
      const [height, reach] = [last.deck!.base + last.deck!.camber, Math.abs(last.s.at - end.at) * partingOf(bridge)];
      return { base: Math.min(height + reach, Math.max(height - reach, end.base)), camber: 0 };
    };
    // Two bridges that meet on a way over the ground are one, with a piece between them that nobody has tagged.
    const acrossGap = (n: number) =>
      goesOn[n]
        ? nodes.findIndex((other, m) => m !== n && goesOn[m] && other.family === nodes[n].family && distance(other.point, nodes[n].point) < SNAP_M)
        : -1;
    bridges.forEach((bridge, b) => {
      if (!sharesDeck(bridge.kind) || under.has(bridge)) return;
      let along: ReturnType<typeof decksAlong> | undefined;
      ends[b].forEach((n, end) => {
        const s = bridge.stations[end ? bridge.stations.length - 1 : 0];
        const at = deckAt(bridge.kind, s);
        const deck = at ?? (bridge.abutment[end] ? undefined : closeBy(bridge, s));
        if (!deck || Math.abs(deck.base + deck.camber - s.base) < 0.5) return;
        // Not one that passes over the way there.
        if (at && !(along ??= decksAlong(bridge, deckAt))[end ? bridge.stations.length - 1 : 0]) return;
        const across = acrossGap(n);
        if (goesOn[n] && across < 0 && deck.base + deck.camber - s.base > BRIDGE_PROFILES.path.clearance) return void under.add(bridge);
        given[n] = deck.base + deck.camber;
        raise.delete(n);
        bridge.abutment[end] = false;
        onDeck.add(n);
        const next = ends.findIndex((nodes) => nodes.includes(across));
        if (next < 0) return;
        given[across] = given[n];
        onDeck.add(across);
        bridges[next].abutment[ends[next].indexOf(across)] = false;
      });
    });
    if (onDeck.size) {
      // A short piece off such a deck ends at stairs, not on the ground. Not one cut at a tile that has not loaded: how it goes on there is unknown.
      bridges.forEach((bridge, b) => {
        if (!sharesDeck(bridge.kind)) return;
        ends[b].forEach((n, end) => {
          const from = given[ends[b][1 - end]];
          if (!bridge.abutment[end] || bridge.abutment[1 - end] || from === undefined || !onDeck.has(ends[b][1 - end])) return;
          const lowest = from - bridge.length * STEEPEST;
          if (given[n] === undefined || given[n]! >= lowest) return;
          given[n] = lowest;
          bridge.abutment[end] = false;
        });
      });
      // A deck that is given is higher than any stairs explain.
      const lifted =
        most &&
        distancesFrom(
          links,
          given.flatMap((h, n) => (h !== undefined && h > most![n] ? [n] : [])),
        );
      ({ heights, settled } = solveHeights(
        links,
        given,
        least,
        most?.map((h, n) => (lifted!.has(n) ? Infinity : h)),
        indoors,
      ));
      heights = raiseAround(links, heights, raise, (n) => given[n] !== undefined, again);
      yield* shapeDecks(bridges, ends, heights, floors, overWays, clearances, apart, climbs, first);
    }
    shareDecks(bridges, roadDecks(bridges), under);
  }
  bridges.forEach((bridge, i) => {
    const { height, stations: least } = clearances[i];
    // It keeps the clearance, or passes over another bridge that does.
    bridge.assumed = !!least && bridge.stations.every((s, k) => s.base - least[k] < STACK_M + 1 && s.base - s.ground < height + STACK_M + 1);
  });
  yield;
  lowerDecks(bridges, ends, tower);
  yield;
  yield* joinDecks(bridges, ends, outlinesAt, () => shareDecks(bridges, roadDecks(bridges), under));
  yield;
  bridges.forEach(shapeRuns);
  bridges.forEach(emerge);
  return bridges;
}

/** Stations where the deck of a track or path has come out of the terrain, see EMERGE_M. */
function emerge({ kind, stations, length, abutment, approach }: Bridge) {
  if (familyOf(kind) === "road") return;
  for (const end of [1, 0] as const) {
    const i = end ? stations.length - 1 : 1;
    const [a, b] = [stations[i - 1], stations[i]];
    if (!abutment[end] || !approach[end] || b.at - a.at < EMERGE_M * 1.2) continue;
    const at = end ? length - EMERGE_M : EMERGE_M;
    const mix = (key: "x" | "y" | "ground" | "base" | "camber") => a[key] + ((b[key] - a[key]) * (at - a.at)) / (b.at - a.at);
    stations.splice(i, 0, { ...b, at, x: mix("x"), y: mix("y"), ground: mix("ground"), base: mix("base"), camber: mix("camber") });
  }
}

/**
 * Heights of the nodes: those given stay (abutments, points remembered), every other one is the mean of its neighbours
 * by nearness, ramps counting next to nothing, so that a ramp follows the bridge and does not bend it, and at least `least`, at most `most`.
 * `settled` tells the nodes whose group has all its loose ends given.
 */
function solveHeights(
  links: Link[][],
  given: (number | undefined)[],
  least: number[],
  most?: number[],
  indoors?: Set<number>,
): { heights: number[]; settled: boolean[] } {
  const heights = given.map((h) => h ?? 0);
  const settled = links.map(() => false);
  const seen = new Set<number>();
  links.forEach((own, start) => {
    if (!own.length || seen.has(start)) return;
    const members = [start];
    seen.add(start);
    for (const n of members)
      for (const { to } of links[n])
        if (!seen.has(to)) {
          seen.add(to);
          members.push(to);
        }
    const fixed = members.filter((n) => given[n] !== undefined);
    const free = members.filter((n) => given[n] === undefined);
    // Every loose end is given a height: nothing in this group is a guess.
    const complete = fixed.length > 0 && free.every((n) => links[n].length > 1 || indoors?.has(n));
    for (const n of members) settled[n] = complete;
    // Start at the mean of the given ones. No end in view: level, at the highest ground under a node.
    const level = fixed.length ? fixed.reduce((sum, n) => sum + heights[n], 0) / fixed.length : Math.max(...members.map((n) => least[n]));
    for (const n of free) heights[n] = Math.min(Math.max(level, least[n], -1e3), most?.[n] ?? Infinity);
    if (!fixed.length) return;
    for (let round = 0, change = 1; round < 1000 && change > 0.005; round++) {
      change = 0;
      for (const n of free) {
        const total = links[n].reduce((sum, l) => sum + l.weight, 0);
        const mean = links[n].reduce((sum, l) => sum + l.weight * heights[l.to], 0) / total;
        const next = Math.min(Math.max(mean, least[n]), most?.[n] ?? Infinity);
        change = Math.max(change, Math.abs(next - heights[n]));
        heights[n] = next;
      }
    }
  });
  return { heights, settled };
}

/** The heights with those at some nodes raised, and what is around them as far as the bridges come down from there, from the nodes in `steep` as fast as they can. */
function raiseAround(links: Link[][], heights: number[], raise: Map<number, number>, fixed: (n: number) => boolean, steep: Set<number>): number[] {
  const next = [...heights];
  const spread = (queue: number[], by: "descent" | "drop") => {
    for (const n of queue)
      for (const link of links[n]) {
        const { to } = link;
        if (fixed(to) || next[n] - link[by] <= next[to] + 0.01) continue;
        next[to] = next[n] - link[by];
        queue.push(to);
      }
  };
  for (const by of ["descent", "drop"] as const) {
    const queue: number[] = [];
    for (const [n, height] of raise)
      if (steep.has(n) === (by === "drop") && height > next[n]) {
        next[n] = height;
        queue.push(n);
      }
    spread(queue, by);
  }
  return next;
}

/** Shortest ways through the network from a set of nodes, up to `most`: in metres, or in how far (m) one can get up or down on them. */
function distancesFrom(links: Link[][], from: Iterable<number>, most = Infinity, by: "length" | "drop" = "length"): Map<number, number> {
  const found = new Map<number, number>();
  for (const n of from) found.set(n, 0);
  let queue = new Set(found.keys());
  while (queue.size) {
    const next = new Set<number>();
    for (const n of queue)
      for (const link of links[n]) {
        const { to } = link;
        const d = found.get(n)! + link[by];
        if (d > most || d >= (found.get(to) ?? Infinity)) continue;
        found.set(to, d);
        next.add(to);
      }
    queue = next;
  }
  return found;
}

/** The least heights of a bridge's stations and ends that leave room for what is below; no `stations` where a camber does that. */
interface Clearance {
  height: number;
  stations?: number[];
  nodes: [number, number];
}

/**
 * What the bridges of a network need as clearance: it grows from the abutments with the way to the nearest one, and an
 * end out of view is none. A bridge between two abutments of its own gets a camber instead, see {@link shapeDecks},
 * unless ships pass below.
 */
function clearancesOf(
  bridges: Bridge[],
  ends: [number, number][],
  links: Link[][],
  overWays: Set<Bridge>,
  open: boolean[],
  given: (number | undefined)[],
  ships: (p: Point) => boolean,
): Clearance[] {
  const double = upperDecks(bridges);
  // Over water, unless one of its bridges is over a road.
  const group = links.map(() => -1);
  const groups: { over: boolean; length: number }[] = [];
  const own = links.map(() => [] as number[]);
  ends.forEach((nodes, b) => nodes.forEach((n) => own[n].push(b)));
  links.forEach((_, start) => {
    if (group[start] >= 0 || !own[start].length) return;
    const members = [start];
    const all = { over: false, length: 0 };
    group[start] = groups.push(all) - 1;
    for (const n of members) {
      for (const b of own[n]) {
        all.over ||= overWays.has(bridges[b]);
        all.length = Math.max(all.length, bridges[b].length);
      }
      for (const { to } of links[n])
        if (group[to] < 0) {
          group[to] = group[start];
          members.push(to);
        }
    }
  });
  const away = distancesFrom(
    links,
    links.flatMap((own, n) => (own.length === 1 && !open[n] ? [n] : [])),
  );
  /** By the grade: how high a bridge gets at a node on its way from the ends whose height is known. */
  const climbs = new Map<number, number[]>();
  const climbTo = (n: number, grade: number) => {
    let reach = climbs.get(grade);
    if (!reach) climbs.set(grade, (reach = climbsFrom(links, given, grade)));
    return reach[n];
  };
  return bridges.map((bridge, b): Clearance => {
    const { over, length } = groups[group[ends[b][0]]];
    const { clearance, grade } = BRIDGE_PROFILES[bridge.kind];
    const height = clearance + (over ? 0 : Math.min(LONG_MOST_M, Math.max(0, length - LONG_M) / LONG_PER_M)) + (double.has(bridge) ? LOWER_DECK_M : 0);
    const { stations } = bridge;
    const whole = bridge.abutment[0] && bridge.abutment[1];
    const alone = whole || familyOf(bridge.kind) === "path";
    // Room for ships, as far as the slope allows on the way from the ends.
    const room = whole && bridge.length < NARROW_M ? undefined : shipRoom(stations, bridge.open, ships);
    if (alone && !room) return { height, nodes: [-1e4, -1e4] };
    const low = lowGround(stations);
    const climb = bridge.kind === "light_rail" || bridge.kind === "tram" ? CITY_RAIL_GRADE : grade;
    const under = double.has(bridge) ? LOWER_DECK_M : 0;
    const [climbStart, climbEnd] = room ? ends[b].map((n) => climbTo(n, climb)) : [];
    const above = room?.map((h, i) =>
      h ? Math.min(low[i] + h + under, climbStart + climb * stations[i].at, climbEnd + climb * (bridge.length - stations[i].at)) : -1e4,
    );
    const toNode = (end: 0 | 1) =>
      above?.reduce((most, h, i) => Math.max(most, h - climb * (end ? bridge.length - stations[i].at : stations[i].at)), -1e4) ?? -1e4;
    if (alone) return { height, stations: above, nodes: [toNode(0), toNode(1)] };
    const steepest = over ? grade : Math.min(grade, LEVEL_GRADE);
    const [start, end] = ends[b].map((n) => away.get(n) ?? Infinity);
    const least = stations.map((s, i) =>
      Math.max(low[i] + Math.min(lowOf(s) ?? height, steepest * Math.min(start + s.at, end + bridge.length - s.at)), above?.[i] ?? -1e4),
    );
    return { height, stations: least, nodes: [Math.max(least[0], toNode(0)), Math.max(least[least.length - 1], toNode(1))] };
  });
}

/** How high each node can be if the network climbs by `grade` (m per m) from the nodes with a `given` height; Infinity where none is in reach. */
function climbsFrom(links: Link[][], given: (number | undefined)[], grade: number): number[] {
  const reach = given.map((h) => h ?? Infinity);
  let queue = new Set(reach.flatMap((h, n) => (h < Infinity ? [n] : [])));
  while (queue.size) {
    const next = new Set<number>();
    for (const n of queue)
      for (const { to, length } of links[n]) {
        const h = reach[n] + length * grade;
        if (h >= reach[to] - 1e-6) continue;
        reach[to] = h;
        next.add(to);
      }
    queue = next;
  }
  return reach;
}

const lowOf = ({ structure }: Station) => structure && LOW[structure];

/** The lower ground around each station, see LOW_GROUND_M. */
function lowGround(stations: Station[]): number[] {
  let [from, to] = [0, 0];
  return stations.map((s) => {
    while (stations[from].at < s.at - LOW_GROUND_M) from++;
    while (to < stations.length && stations[to].at <= s.at + LOW_GROUND_M) to++;
    const step = Math.max(1, Math.floor((to - from) / 12));
    const around: number[] = [];
    for (let i = from; i < to; i += step) around.push(stations[i].ground);
    around.sort((a, b) => a - b);
    return Math.min(s.ground, around[Math.floor(around.length * LOW_GROUND_SHARE)]);
  });
}

/** How far a bridge and another one it crosses can get apart (m) between their crossing and where they meet, if they do. */
type Apart = (bridge: Bridge, at: number, other: Bridge, otherAt: number) => number;

function partings(ends: [number, number][], links: Link[][], bridges: Bridge[]): Apart {
  const index = new Map(bridges.map((bridge, b) => [bridge, b]));
  const known = new Map<number, Map<number, number>>();
  const around = (n: number) => {
    let found = known.get(n);
    if (!found) known.set(n, (found = distancesFrom(links, [n], STACK_M, "drop")));
    return found;
  };
  return (bridge, at, other, otherAt) => {
    const parting = partingOf(bridge);
    let room = Infinity;
    ends[index.get(bridge)!].forEach((n, i) => {
      const out = (i ? bridge.length - at : at) * parting;
      if (out > STACK_M) return;
      const from = around(n);
      ends[index.get(other)!].forEach((m, j) => {
        const between = from.get(m);
        if (between !== undefined) room = Math.min(room, out + between + (j ? other.length - otherAt : otherAt) * partingOf(other));
      });
    });
    // Nor can tracks that lie side by side at the switch where one of the two begins.
    if (familyOf(bridge.kind) === "track" && familyOf(other.kind) === "track")
      for (const [one, oneAt, two, twoAt] of [
        [bridge, at, other, otherAt],
        [other, otherAt, bridge, at],
      ] as const)
        for (const i of [0, 1]) {
          const out = (i ? one.length - oneAt : oneAt) * parting;
          if (one.abutment[i] || out >= room) continue;
          const end = pointOf(one.stations[i ? one.stations.length - 1 : 0]);
          for (const s of two.stations) if (distance(pointOf(s), end) < BESIDE_M) room = Math.min(room, out + Math.abs(s.at - twoAt) * parting);
        }
    return room;
  };
}

/** Takes the bridges on along the ways that continue at their abutments; how far (m) at the start / the end of each. */
function extend(
  edges: Edge[],
  nodes: { point: Point; edges: Set<number>; open: boolean; meets?: number }[],
  ways: Road[],
  ground: Ground,
  indoors: Set<number>,
): [number, number][] {
  const uses = new Map<number, number>();
  for (const e of edges) for (const n of e.nodes) uses.set(n, (uses.get(n) ?? 0) + 1);
  const ends = edges.flatMap((e, i) =>
    ([0, 1] as const).flatMap((end) => {
      const n = e.nodes[end];
      if (uses.get(n) !== 1 || nodes[n].open || nodes[n].meets !== undefined || indoors.has(n) || e.kind === "steps") return [];
      const { points, kind } = e;
      return [{ i, end, at: points[end ? points.length - 1 : 0], from: points[end ? points.length - 2 : 1], kind, ramp: e.ramp, length: lengthOf(points) }];
    }),
  );
  const added = edges.map((): [number, number] => [0, 0]);
  approaches(ends, ways, ground).forEach((line, k) => {
    if (!line.length) return;
    const { i, end, at } = ends[k];
    const e = edges[i];
    const layer = e.layers[end ? e.layers.length - 1 : 0];
    const layers = line.map(() => layer);
    const structures = line.map(() => undefined);
    e.points = end ? [...e.points, ...line] : [...[...line].reverse(), ...e.points];
    e.layers = end ? [...e.layers, ...layers] : [...layers, ...e.layers];
    e.structures = end ? [...e.structures, ...structures] : [...structures, ...e.structures];
    nodes[e.nodes[end]].point = line[line.length - 1];
    added[i][end] = lengthOf([at, ...line]);
  });
  return added;
}

/**
 * Bridges whose approaches meet on a short stretch between them, such as an island in a cutting, are one bridge with a
 * junction there: no way comes down to the ground for so short a stretch.
 */
function joinAcross(edges: Edge[], nodes: { point: Point; open: boolean; meets?: number }[], approach: [number, number][]) {
  const uses = new Map<number, number>();
  for (const e of edges) for (const n of e.nodes) uses.set(n, (uses.get(n) ?? 0) + 1);
  const ends = new Grid<{ i: number; end: 0 | 1 }>(SNAP_M);
  edges.forEach(({ nodes: own, kind }, i) => {
    for (const end of [0, 1] as const) {
      const n = own[end];
      if (!approach[i][end] || uses.get(n) !== 1) continue;
      const { point } = nodes[n];
      const other = ends
        .near(...point)
        .find(
          (o) =>
            o.i !== i &&
            edges[o.i].kind === kind &&
            distance(nodes[edges[o.i].nodes[o.end]].point, point) < SAME_M &&
            approach[o.i][o.end] + approach[i][end] <= ISLAND_M,
        );
      if (!other) {
        ends.add(...point, { i, end });
        continue;
      }
      own[end] = edges[other.i].nodes[other.end];
    }
  });
}

/** The bridges, without their approaches, that cross a road or track on the ground. */
function crossesWays(bridges: Bridge[], ways: Road[]): Set<Bridge> {
  const grid = new Grid<{ bridge: Bridge; a: Point; b: Point }>(24);
  for (const bridge of bridges)
    bridge.stations.forEach((s, i) => {
      if (!i || s.at < bridge.approach[0] + 1 || bridge.stations[i - 1].at > bridge.length - bridge.approach[1] - 1) return;
      const a = pointOf(bridge.stations[i - 1]);
      grid.add((a[0] + s.x) / 2, (a[1] + s.y) / 2, { bridge, a, b: pointOf(s) });
    });
  const found = new Set<Bridge>();
  if (bridges.length)
    for (const { points, family } of ways) {
      if (family === "path") continue;
      for (let i = 1; i < points.length; i++) {
        const p = points[i - 1];
        const q = points[i];
        const n = Math.max(1, Math.ceil(distance(p, q) / 18));
        for (let k = 0; k < n; k++)
          for (const { bridge, a, b } of grid.near(p[0] + ((q[0] - p[0]) * (k + 0.5)) / n, p[1] + ((q[1] - p[1]) * (k + 0.5)) / n))
            if (!found.has(bridge) && crossing(p, q, a, b) !== undefined) found.add(bridge);
      }
    }
  return found;
}

/** From 0 at an abutment to 1 a little behind the approach: the deck comes out of the terrain there without a step. */
export function rising({ kind, abutment, approach, length }: Bridge, at: number): number {
  const isRoad = familyOf(kind) === "road";
  const start = abutment[0] && approach[0] ? Math.min(1, at / (isRoad ? approach[0] + RISE_M : EMERGE_M)) : 1;
  const end = abutment[1] && approach[1] ? Math.min(1, (length - at) / (isRoad ? approach[1] + RISE_M : EMERGE_M)) : 1;
  return Math.min(start, end);
}
const aboveGround = (bridge: Bridge, { at }: Station) => DECK_ABOVE_GROUND_M * rising(bridge, at);

/** Roads and tracks do not rise for a path below them, whose height is the less certain one, unless they end out of view and theirs is only a guess. */
const yields = (below: Bridge, above: Bridge) => familyOf(below.kind) === "path" && familyOf(above.kind) !== "path" && (above.settled || !below.settled);

/** Heights that crossings ask of the stations of a bridge that had its deck before the one it crosses. */
type Floors = Map<Bridge, number[]>;

/**
 * The deck of every bridge between the heights of its ends: over the terrain, over bridges below, beside its neighbours.
 * `needs` are the heights that crossings near the ends ask of the nodes there, `late` whether `floors` have risen, which
 * only the next round can heed.
 * With `first`, the heights of an earlier round, a deck counts no higher for others than RISE_AGAIN_M above that.
 */
function* shapeDecks(
  bridges: Bridge[],
  ends: [number, number][],
  heights: number[],
  floors: Floors,
  overWays: Set<Bridge>,
  clearances: Clearance[],
  apart: Apart,
  climbs: (number[] | undefined)[],
  first?: Map<Station, number>,
): Steps<{ needs: Map<number, number>; late: boolean }> {
  let late = false;
  const needs = new Map<number, number>();
  /** The height of a deck that others have to clear, see RISE_AGAIN_M. */
  const counts = (s: Station) => (first ? Math.min(s.base, first.get(s)! + RISE_AGAIN_M) : s.base);
  // What others adapt to comes first: lower bridges, then through roads before ramps, long ones before short ones.
  const top = bridges.map((b) => Math.max(...b.stations.map((s) => s.layer)));
  const order = bridges.map((_, i) => i).sort((i, j) => top[i] - top[j] || +bridges[i].ramp - +bridges[j].ramp || bridges[j].length - bridges[i].length);
  const size = 24;
  const done = new Grid<{ bridge: Bridge; i: number; ends: [number, number] }>(size);
  /** Whether `other` starts or ends where `s` is: at the same junction or side by side. */
  const startsAt = (s: Station, node: number, other: { bridge: Bridge; ends: [number, number] }) => {
    const { stations } = other.bridge;
    return other.ends.includes(node) || [stations[0], stations[stations.length - 1]].some((e) => Math.hypot(e.x - s.x, e.y - s.y) < BESIDE_M);
  };
  for (const index of order) {
    const bridge = bridges[index];
    const { stations } = bridge;
    const last = stations.length - 1;
    const nodes = ends[index];
    const climbing = Math.max(MAX_GRADE, partingOf(bridge));
    const least = stations.map((s, k) =>
      k === 0
        ? heights[nodes[0]]
        : k === last
          ? heights[nodes[1]]
          : Math.max(s.ground + aboveGround(bridge, s), floors.get(bridge)?.[k] ?? -1e4, clearances[index].stations?.[k] ?? -1e4),
    );

    // Over a bridge of a lower layer that it crosses.
    for (let k = 1; k <= last; k++) {
      const a = stations[k - 1];
      const b = stations[k];
      for (const other of done.near((a.x + b.x) / 2, (a.y + b.y) / 2)) {
        const d = other.bridge.stations[other.i];
        if (b.layer <= d.layer || yields(other.bridge, bridge)) continue;
        const c = other.bridge.stations[other.i - 1];
        const t = cross(a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y);
        if (t === undefined) continue;
        // Where the two part from each other they touch, but do not cross.
        if (nodes.some((n, end) => (end ? bridge.length - b.at : a.at) < TOUCH_M && startsAt(stations[end ? last : 0], n, other))) continue;
        const room = apart(bridge, b.at, other.bridge, d.at);
        if (room < LEAST_STACK_M) continue;
        const [from, to] = [counts(c), counts(d)];
        const need = from + (to - from) * t + Math.min(STACK_M, room);
        if (k - 1 > 0) least[k - 1] = Math.max(least[k - 1], need);
        if (k < last) least[k] = Math.max(least[k], need);
        for (const [n, away] of [
          [nodes[0], a.at],
          [nodes[1], bridge.length - b.at],
        ])
          needs.set(n, Math.max(needs.get(n) ?? -1e4, need - away * climbing));
      }
    }

    floors.get(bridge)?.forEach((need, k) => {
      needs.set(nodes[0], Math.max(needs.get(nodes[0]) ?? -1e4, need - stations[k].at * climbing));
      needs.set(nodes[1], Math.max(needs.get(nodes[1]) ?? -1e4, need - (bridge.length - stations[k].at) * climbing));
    });
    for (let k = 1; k < last; k++) {
      const fromStart = bridge.abutment[0] ? heights[nodes[0]] + stations[k].at * STEEPEST : Infinity;
      const fromEnd = bridge.abutment[1] ? heights[nodes[1]] + (bridge.length - stations[k].at) * STEEPEST : Infinity;
      least[k] = Math.min(least[k], Math.max(stations[k].ground + aboveGround(bridge, stations[k]), Math.min(fromStart, fromEnd)));
    }
    const free = [...least];

    // Leaving another bridge, the two decks are one surface until they part.
    const follow = (from: number, step: 1 | -1): number => {
      const node = nodes[step === 1 ? 0 : 1];
      // Off its abutment only a ramp goes along with the bridge it starts beside.
      if (!bridge.ramp && bridge.abutment[step === 1 ? 0 : 1]) return from;
      let height = least[from];
      let k = from + step;
      for (; k > 0 && k < last; k += step) {
        const s = stations[k];
        let best: { height: number; d: number } | undefined;
        for (const other of done.near(s.x, s.y)) {
          const { bridge: host, i } = other;
          if (sharesDeck(host.kind)) continue;
          const c = host.stations[i - 1];
          const d = host.stations[i];
          const hit = closestWithin(s, c, d, (bridge.width + host.width) / 2);
          if (!hit) continue;
          // Another layer that does not start here too is a bridge it crosses.
          if (d.layer !== s.layer && !startsAt(stations[step === 1 ? 0 : last], node, other)) continue;
          // Past the host's end it goes on alone.
          if ((i === 1 && hit.t === 0) || (i === host.stations.length - 1 && hit.t === 1)) continue;
          const h = c.base + (d.base - c.base) * hit.t;
          if (hit.d < (bridge.width + host.width) / 2 && Math.abs(h - height) < 1.5 && (!best || hit.d < best.d)) best = { height: h, d: hit.d };
        }
        if (!best) break;
        // The junction can be a little off the other deck: get there gently.
        const reach = Math.abs(s.at - stations[k - step].at) * MAX_GRADE;
        least[k] = height = Math.min(height + reach, Math.max(height - reach, best.height));
      }
      return k - step;
    };
    let from = follow(0, 1);
    let to = Math.max(from, follow(last, -1));
    // What the ground and the crossings ask for, without the decks it follows.
    const string = () =>
      tightOver(
        stations.slice(from, to + 1).map((s) => s.at),
        stations.slice(from, to + 1).map((_, k) => (k === 0 || from + k === to ? least : free)[from + k]),
      );
    const grade = (heights: number[], k: number) => Math.abs(heights[k] - heights[k - 1]) / Math.max(1, stations[from + k].at - stations[from + k - 1].at);
    // Following the other deck for long can leave too little length to climb: part from it earlier then.
    // One that is steep whatever it does stays on the deck.
    const direct = Math.abs(heights[nodes[1]] - heights[nodes[0]]) / Math.max(1, bridge.length);
    const limit = direct > MAX_GRADE ? Infinity : MAX_GRADE;
    let between = string();
    while (between.length > 1) {
      const [steepStart, steepEnd] = [from > 0 && grade(between, 1) > limit, to < last && grade(between, between.length - 1) > limit];
      if (!steepStart && !steepEnd) break;
      if (steepStart) from--;
      if (steepEnd) to++;
      between = string();
    }
    stations.forEach((s, k) => (s.base = k > from && k < to ? between[k - from] : least[k]));
    // Between its flights a stair is level.
    const climb = climbs[index];
    const total = climb?.[last];
    if (climb && total) stations.forEach((s, k) => k > 0 && k < last && (s.base = Math.max(free[k], least[0] + ((least[last] - least[0]) * climb[k]) / total)));

    // On flat ground the terrain shows nothing to cross: rise towards the clearance, as far as the slope allows.
    if (bridge.abutment[0] && bridge.abutment[1]) {
      const { grade } = BRIDGE_PROFILES[bridge.kind];
      const lows = stations.map(lowOf).filter((h) => h !== undefined);
      const clearance = lows.length > stations.length / 2 ? Math.min(...lows) : clearances[index].height;
      const highest = Math.max(...stations.map((s) => s.base - s.ground));
      const steepest = overWays.has(bridge) ? grade : Math.min(grade, LEVEL_GRADE);
      const rise = Math.min(Math.max(0, clearance - highest), (steepest * bridge.length) / Math.PI);
      for (const s of stations) s.camber = (rise * (1 - Math.cos((2 * Math.PI * s.at) / bridge.length))) / 2;
    }
    // Under a bridge of a higher layer that has its deck already: that one has to rise in the next round.
    for (let k = 1; k <= last; k++) {
      const a = stations[k - 1];
      const b = stations[k];
      for (const { bridge: over, i, ends: overEnds } of done.near((a.x + b.x) / 2, (a.y + b.y) / 2)) {
        const d = over.stations[i];
        if (b.layer >= d.layer || yields(bridge, over)) continue;
        const c = over.stations[i - 1];
        const t = cross(a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y);
        if (t === undefined || nodes.some((n) => overEnds.includes(n))) continue;
        const gap = c.base + (d.base - c.base) * t - Math.max(counts(a), counts(b));
        // Less than that is a ramp on the surface of the deck it parts from.
        const stack = Math.min(STACK_M, apart(over, d.at, bridge, b.at));
        if (stack < LEAST_STACK_M || gap < 1.5 || gap > stack - 0.2) continue;
        const own = floors.get(over) ?? over.stations.map(() => -1e4);
        for (const j of [i - 1, i]) own[j] = Math.max(own[j], over.stations[j].base + stack - gap);
        floors.set(over, own);
        late = true;
      }
    }
    for (let i = 1; i <= last; i++) done.add((stations[i - 1].x + stations[i].x) / 2, (stations[i - 1].y + stations[i].y) / 2, { bridge, i, ends: nodes });
    yield;
  }
  return { needs, late };
}

/**
 * A bridge that runs along under one of a higher `layer` is its lower deck, such as a metro under a road. Both have their
 * abutments at the same height, so the lower one goes down; at its abutments that takes it into the ground, as a tunnel.
 */
function lowerDecks(bridges: Bridge[], ends: [number, number][], tower: Set<Bridge>) {
  const above = higherDecks(bridges);
  if (!above) return;
  const drops = bridges.map((bridge) => {
    // Its flights lie above each other as close as they are.
    if (tower.has(bridge)) return undefined;
    let under = 0;
    const drop = bridge.stations.map((s) => {
      let most: number | undefined;
      for (const { bridge: host, i } of above(s)) {
        if (host === bridge) continue;
        const c = host.stations[i - 1];
        const d = host.stations[i];
        const hit = closestWithin(s, c, d, host.width / 2);
        if (!hit || hit.d > host.width / 2) continue;
        const top = c.base + c.camber + (d.base + d.camber - c.base - c.camber) * hit.t;
        most = Math.max(most ?? 0, s.base + s.camber - (top - LOWER_DECK_M));
      }
      if (most !== undefined) under++;
      return most ?? 0;
    });
    // Else it only crosses below.
    if (under < bridge.stations.length / 2) return undefined;
    // Down and up again no steeper than a bridge may be.
    const { stations } = bridge;
    const ease = (i: number, from: number) => (drop[i] = Math.max(drop[i], drop[from] - Math.abs(stations[i].at - stations[from].at) * MAX_GRADE));
    for (let i = 1; i < drop.length; i++) ease(i, i - 1);
    for (let i = drop.length - 2; i >= 0; i--) ease(i, i + 1);
    // Nobody would see it in the ground or the water. Only its ends may go there, as a metro does.
    if (stations.filter((s, i) => s.base + s.camber - drop[i] < s.ground).length > stations.length / 2) return undefined;
    return drop;
  });
  // Where it goes on in a bridge that stays up, it comes up to that.
  const stays = new Set(ends.flatMap((nodes, b) => (drops[b] ? [] : nodes)));
  bridges.forEach(({ stations, length }, b) => {
    drops[b]?.forEach((drop, i) => {
      const s = stations[i];
      const [start, end] = ends[b].map((n, k) => (stays.has(n) ? (k ? length - s.at : s.at) * MAX_GRADE : Infinity));
      s.base -= Math.min(drop, start, end);
    });
  });
}

/** The stretches of a higher layer around a station; undefined if all bridges are on one. Most stations have none above. */
function higherDecks(bridges: Bridge[]): ((s: Station) => readonly { bridge: Bridge; i: number }[]) | undefined {
  const grids = new Map<number, Grid<{ bridge: Bridge; i: number }>>();
  for (const bridge of bridges)
    bridge.stations.forEach((s, i) => {
      if (!i) return;
      let grid = grids.get(s.layer);
      if (!grid) grids.set(s.layer, (grid = new Grid(24)));
      grid.add((bridge.stations[i - 1].x + s.x) / 2, (bridge.stations[i - 1].y + s.y) / 2, { bridge, i });
    });
  if (grids.size < 2) return undefined;
  const none: { bridge: Bridge; i: number }[] = [];
  return ({ x, y, layer }) => {
    let found: readonly { bridge: Bridge; i: number }[] = none;
    for (const [l, grid] of grids) {
      const near = l > layer ? grid.near(x, y) : none;
      if (near.length) found = found.length ? [...found, ...near] : near;
    }
    return found;
  };
}

/** The bridges that have another one as their lower deck, as {@link lowerDecks} finds them. */
function upperDecks(bridges: Bridge[]): Set<Bridge> {
  const found = new Set<Bridge>();
  const above = higherDecks(bridges);
  if (!above) return found;
  for (const bridge of bridges) {
    const { stations } = bridge;
    if (familyOf(bridge.kind) === "path") continue;
    const hosts = new Map<Bridge, number>();
    let under = 0;
    for (const s of stations) {
      const over = new Set<Bridge>();
      for (const { bridge: host, i } of above(s)) {
        if (host === bridge || over.has(host)) continue;
        const hit = closestWithin(s, host.stations[i - 1], host.stations[i], host.width / 2);
        if (hit && hit.d <= host.width / 2) over.add(host);
      }
      if (over.size) under++;
      for (const host of over) hosts.set(host, (hosts.get(host) ?? 0) + 1);
    }
    if (under < stations.length / 2) continue;
    for (const [host, n] of hosts) if (n > host.stations.length / 2) found.add(host);
  }
  return found;
}

const sharesDeck = (kind: BridgeKind) => !!(BRIDGE_PROFILES[kind] as BridgeProfile).shares;

/** A path beside a road's deck is this far (m) above a rise of the ground that is higher than the deck. */
const OVER_RISE_M = 0.2;

/** The height of a road's deck of this layer at a point on it, or for a path beside it; of several the one closest to `base` too. */
type DeckAt = (kind: BridgeKind, s: { x: number; y: number; layer: number; base: number }) => { base: number; camber: number; beside: boolean } | undefined;

function roadDecks(bridges: Bridge[]): DeckAt {
  const grid = new Grid<{ host: Bridge; i: number; layers: Set<number> }>(24);
  for (const host of bridges) {
    if (familyOf(host.kind) !== "road") continue;
    const layers = new Set(host.stations.map(({ layer }) => layer));
    host.stations.forEach((s, i) => {
      if (i) grid.add((host.stations[i - 1].x + s.x) / 2, (host.stations[i - 1].y + s.y) / 2, { host, i, layers });
    });
  }
  return (kind, s) => {
    const beside = familyOf(kind) === "path" ? BRIDGE_PROFILES[kind].width / 2 + BESIDE_DECK_M : 0;
    let best: ({ off: number } & ReturnType<DeckAt>) | undefined;
    for (const { host, i, layers } of grid.near(s.x, s.y)) {
      const c = host.stations[i - 1];
      const d = host.stations[i];
      // A stretch without a layer has that of the bridge before and after it.
      if (d.layer !== s.layer && (d.layer || !layers.has(s.layer))) continue;
      const hit = closestWithin(s, c, d, host.width / 2 + beside);
      if (!hit || hit.d > host.width / 2 + beside) continue;
      const base = c.base + (d.base - c.base) * hit.t;
      const camber = c.camber + (d.camber - c.camber) * hit.t;
      const off = hit.d + Math.abs(base + camber - s.base);
      if (!best || off < best.off) best = { off, base, camber, beside: hit.d > host.width / 2 };
    }
    return best;
  };
}

/**
 * The decks of roads that each station of a bridge lies on or beside. A deck far above or below the one before is not a
 * step in the way but another bridge that passes there: only those of the longest stretch count.
 */
function decksAlong({ kind, stations }: Bridge, deckAt: DeckAt): ReturnType<DeckAt>[] {
  const on = stations.map((s) => deckAt(kind, s));
  const steepest = partingOf({ kind });
  const starts: number[] = [];
  let last = -1;
  on.forEach((deck, i) => {
    if (!deck) return;
    const before = on[last];
    const step = before && Math.abs(deck.base + deck.camber - before.base - before.camber);
    if (step === undefined || step > DECK_STEP_M + (stations[i].at - stations[last].at) * steepest) starts.push(i);
    last = i;
  });
  if (starts.length < 2) return on;
  const count = starts.map((from, k) => on.slice(from, starts[k + 1]).filter(Boolean).length);
  const longest = count.indexOf(Math.max(...count));
  return on.map((deck, i) => (i >= starts[longest] && i < (starts[longest + 1] ?? on.length) ? deck : undefined));
}

/**
 * Tracks in a road and the paths beside it are at the height of the road's deck, for most of their length at least. They
 * leave it no steeper than bridges part. Not those that pass `under` it.
 */
function shareDecks(bridges: Bridge[], deckAt: DeckAt, under: Set<Bridge>) {
  for (const bridge of bridges) {
    if (!sharesDeck(bridge.kind) || under.has(bridge)) continue;
    const on = decksAlong(bridge, deckAt);
    if (on.filter(Boolean).length < bridge.stations.length / 2) continue;
    bridge.carried = true;
    on.forEach((deck, i) => {
      if (!deck) return;
      const s = bridge.stations[i];
      // The road's deck lies on the terrain, what is beside it may be on a rise of its own.
      const isBuried = deck.beside && i > 0 && i < on.length - 1 && deck.base + deck.camber < s.ground;
      Object.assign(s, { base: isBuried ? s.ground + OVER_RISE_M - deck.camber : deck.base, camber: deck.camber });
    });
    if (!on.includes(undefined)) continue;
    const { stations } = bridge;
    const steepest = partingOf(bridge);
    const ease = (i: number, from: number) => {
      const [s, before] = [stations[i], stations[from]];
      const [height, reach] = [before.base + before.camber, Math.abs(s.at - before.at) * steepest];
      s.base = Math.max(s.ground, Math.min(height + reach, Math.max(height - reach, s.base + s.camber))) - s.camber;
    };
    const [first, last] = [on.findIndex(Boolean), on.length - 1 - [...on].reverse().findIndex(Boolean)];
    for (let i = first + 1; i < last; i++) if (!on[i]) ease(i, i - 1);
    for (let i = last - 1; i > first; i--) if (!on[i]) ease(i, i + 1);
    // The ends stay where others meet them.
    for (let i = last + 1; i < on.length - 1; i++) ease(i, i - 1);
    for (let i = first - 1; i > 0; i--) ease(i, i + 1);
  }
}

const pointOf = ({ x, y }: Station): Point => [x, y];

/** Where the segment a–b crosses c–d, as a fraction of c–d. */
export const crossing = (a: Point, b: Point, c: Point, d: Point) => cross(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1]);

function cross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): number | undefined {
  const rx = bx - ax;
  const ry = by - ay;
  const sx = dx - cx;
  const sy = dy - cy;
  const det = rx * sy - ry * sx;
  if (Math.abs(det) < 1e-9) return undefined;
  const t = ((cx - ax) * sy - (cy - ay) * sx) / det;
  const u = ((cx - ax) * ry - (cy - ay) * rx) / det;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? u : undefined;
}

/** How far (m) the flights of a stair with landings go up to each station, see {@link stationsAlong}. */
function climbAlong(edge: Edge): number[] | undefined {
  const { landings } = edge;
  if (!landings?.length) return undefined;
  const isLanding = (p: Point) => landings.some((line) => line.some((b, i) => i > 0 && closest(p, line[i - 1], b).d < 0.05));
  let climb = 0;
  return stationsAlong(edge).map((s, i, all) => {
    const before = all[i - 1];
    if (before && !isLanding([(before.x + s.x) / 2, (before.y + s.y) / 2])) climb += s.at - before.at;
    return climb;
  });
}

/** The line's own points and enough between them that no two are farther apart than STATION_M. */
function stationsAlong({ points, layers, structures }: Edge): Pick<Station, "x" | "y" | "at" | "layer" | "structure">[] {
  const out = [{ x: points[0][0], y: points[0][1], at: 0, layer: layers[0], structure: structures[0] }];
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const d = distance(a, b);
    if (d < 0.05) continue;
    const n = Math.ceil(d / STATION_M);
    const start = out[out.length - 1].at;
    for (let k = 1; k <= n; k++)
      out.push({
        x: a[0] + ((b[0] - a[0]) * k) / n,
        y: a[1] + ((b[1] - a[1]) * k) / n,
        at: start + (d * k) / n,
        layer: layers[i - 1],
        structure: structures[i - 1],
      });
  }
  return out;
}
