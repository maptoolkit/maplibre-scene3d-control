import { MeshBuilder as Builder, type Vec, type Vertex } from "../mesh";
import { BESIDE_DECK_M, closest, familyOf, Grid, rising, type Bridge } from "./network";
import { sidesOf, type Ribbon } from "../styleLines";
import { BRIDGE_PROFILES, type BridgePart, type BridgeProfile, type Point, type Road } from "./types";

/** The parts in the order of their index in the vertices. */
export const BRIDGE_PARTS: readonly BridgePart[] = ["structure", "motorway", "ramp", "ballast", "path"];
type MeshBuilder = Builder<BridgePart>;

/** The deck lies this far above its ends' ground, so that it does not flicker with the terrain. */
const LIFT = 0.15;
/** A major road lies this much above the ramps and half as much above the minor roads that join it, so that its surface wins where they overlap. */
const LIFT_OVER_RAMP = 0.15;
/** The style's lines lie this far above the deck. */
const ABOVE_DECK = 0.03;
/** ... of another bridge, whose heights are its own. */
const ABOVE_OTHER_DECK = 0.25;
/** Thickness of the deck slab at its edge. */
const SLAB = 0.5;
/** Piers and abutments reach this far into the ground, for slopes and for coarser terrain farther away. */
const FOOT = 4;
/** At an abutment the deck lies this far under the terrain, so that it comes out of it instead of ending in a step. */
const SUNK = 0.1;
/** ... and one that is not as wide as the style's road is narrower there by this share. */
const NARROWED = 0.12;
/** Along the approach the deck has a parapet only where it stands at least this high above the ground. */
const PARAPET_FROM = 0.8;
/** An arched viaduct needs this height above the ground, and this length. */
const ARCH_MIN_HEIGHT = 10;
const ARCH_MIN_LENGTH = 40;
const ARCH_STEPS = 8;
/** Piers of bridges this close to each other (m) stand in line. */
const PIER_ROW = 30;
/** Between a pier and the edge of a road or a deck it stands beside (m). */
const PIER_GAP = 0.5;
/** From the middle of a track to its rail (m). */
const RAIL_M = 0.75;
/** What fills the gap to a road that is drawn narrower lies this far (m) under its surface and reaches this far below it. */
const FILL_BELOW = 0.15;
const FILL_UNDER = 1;
/** ... and runs along it like this (cosine). */
const ALONG = 0.9;
/** Steps (m) in which a pier moves along its bridge to find a free place. */
const PIER_STEP = 2;
/** Below this height above the ground a pier would not show. */
const PIER_MIN_HEIGHT = 2;

/** The bridge at some distance along it: position, direction, the way to its left, heights. */
/** The width of a road's deck comes from the style and changes with the zoom: `half` (m) now, and which one it is. */
export interface Spread {
  half: number;
  index: number;
}
export type SpreadOf = (bridge: Bridge) => Spread | undefined;

interface Frame {
  x: number;
  y: number;
  /** Along the bridge. */
  dir: Point;
  /** To the left of it, longer than 1 in a bend so that the deck keeps its width. */
  left: Point;
  ground: number;
  base: number;
  /** Offset of the deck's surface. */
  deck: number;
  spread?: Spread;
}

/** Distances from the bridge's axis (left positive) and offsets from the deck, joined by a face from station to station. */
type Strip = [from: [side: number, offset: number], to: [side: number, offset: number], out: [side: number, up: number], part: BridgePart];

/** The bridge at every distance along it. */
function framesOf(bridge: Bridge, spread?: Spread): { frames: Frame[]; at: (distance: number) => Frame } {
  const { stations } = bridge;
  const unit = (i: number): Point => {
    const [a, b] = [stations[i], stations[i + 1]];
    const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return [(b.x - a.x) / d, (b.y - a.y) / d];
  };
  const { surface } = BRIDGE_PROFILES[bridge.kind];
  // A path beside a road overlaps its deck: a sidewalk on top of it.
  const lift = bridge.ramp ? 0 : bridge.carried && surface === "path" ? LIFT_OVER_RAMP * 2 : surface === "ramp" ? LIFT_OVER_RAMP / 2 : LIFT_OVER_RAMP;
  const frames = stations.map((s, i): Frame => {
    const before = unit(Math.max(0, i - 1));
    const after = unit(Math.min(stations.length - 2, i));
    const sum: Point = [before[0] + after[0], before[1] + after[1]];
    const l = Math.hypot(...sum);
    const dir: Point = l > 0.1 ? [sum[0] / l, sum[1] / l] : after;
    const up = rising(bridge, s.at);
    // Narrower where it comes out of the terrain: no corners beside the road, which the style may draw narrower.
    const miter = (spread ? 1 : 1 - NARROWED * (1 - up)) / Math.max(0.6, dir[0] * after[0] + dir[1] * after[1]);
    return {
      x: s.x,
      y: s.y,
      dir,
      left: [-dir[1] * miter, dir[0] * miter],
      ground: s.ground,
      base: s.base,
      deck: s.camber - SUNK + (LIFT + lift + SUNK) * up,
      spread,
    };
  });
  const at = (distance: number): Frame => {
    let i = 0;
    while (i < stations.length - 2 && stations[i + 1].at < distance) i++;
    const [s, e] = [stations[i], stations[i + 1]];
    const t = Math.max(0, Math.min(1, (distance - s.at) / (e.at - s.at || 1)));
    const [a, b] = [frames[i], frames[i + 1]];
    const mix = (p: number, q: number) => p + (q - p) * t;
    const dir = unit(i);
    return {
      x: mix(a.x, b.x),
      y: mix(a.y, b.y),
      dir,
      left: [mix(a.left[0], b.left[0]), mix(a.left[1], b.left[1])],
      ground: mix(a.ground, b.ground),
      base: mix(a.base, b.base),
      deck: mix(a.deck, b.deck),
      spread,
    };
  };
  return { frames, at };
}

/** A point beside the axis: on the deck's height plus `offset`. */
const beside = (f: Frame, side: number, offset: number): Vertex => [
  f.x + f.left[0] * side,
  f.y + f.left[1] * side,
  f.base,
  f.deck + offset,
  ...growth(f, f.left, side),
];

/** How a point beside the axis moves as the deck gets wider: the edges with it, what is farther in by its share. */
function growth({ spread }: Frame, left: Point, side: number): [number, number, number] {
  if (!spread) return [0, 0, 0];
  const share = Math.max(-1, Math.min(1, side / spread.half));
  return [left[0] * share, left[1] * share, spread.index];
}

/** An upright block across the bridge at `f`, from `top` under the deck down to `bottom` (undefined: into the ground). */
function block(mesh: MeshBuilder, f: Frame, along: [number, number], halfWidth: number, top: number, bottom?: number, bottomHalfWidth = halfWidth) {
  const corner = (u: number, v: number, low: boolean): Vertex => {
    const side = v * (low ? bottomHalfWidth : halfWidth);
    const [x, y] = [f.x + f.dir[0] * u - f.dir[1] * side, f.y + f.dir[1] * u + f.dir[0] * side];
    const grow = growth(f, [-f.dir[1], f.dir[0]], side);
    if (!low) return [x, y, f.base, f.deck + top, ...grow];
    return bottom === undefined ? [x, y, Math.min(f.ground, f.base), -FOOT, ...grow] : [x, y, f.base, f.deck + bottom, ...grow];
  };
  const [from, to] = along;
  const d = f.dir;
  const sides: [number, number, number, number, Vec][] = [
    [from, -1, to, -1, [d[1], -d[0], 0]],
    [from, 1, to, 1, [-d[1], d[0], 0]],
    [from, -1, from, 1, [-d[0], -d[1], 0]],
    [to, -1, to, 1, [d[0], d[1], 0]],
  ];
  for (const [u, v, s, t, out] of sides) mesh.quad(corner(u, v, true), corner(s, t, true), corner(s, t, false), corner(u, v, false), out, "structure");
}

/** Deck, girder, parapets and rails: a cross-section drawn along the bridge. */
/** From the edge of a deck to that of the road or sidewalk beside it, and the height of that one. */
interface Gap {
  width: number;
  base: number;
  offset: number;
}

function addDeck(
  mesh: MeshBuilder,
  bridge: Bridge,
  frames: Frame[],
  half: number,
  depth: number,
  parapets: [left: boolean, right: boolean][],
  onRoad: boolean[],
  gaps: [left: Gap | undefined, right: Gap | undefined][],
) {
  const profile: BridgeProfile = BRIDGE_PROFILES[bridge.kind];
  const { height, width } = profile.parapet;
  const surface = (bridge.ramp && profile.ramp?.surface) || profile.surface;
  const web = half * 0.6;
  const common: Strip[] = [
    [[-half + width, 0], [half - width, 0], [0, 1], surface],
    [[-web, -depth], [web, -depth], [0, -1], "structure"],
  ];
  for (let i = 1; i < frames.length; i++) {
    const [a, b] = [frames[i - 1], frames[i]];
    // Tracks in a road are only the style's line on its deck, but the road may be drawn too narrow for them.
    if (onRoad[i - 1] && onRoad[i]) continue;
    const strips = [...common];
    ([1, -1] as const).forEach((s, k) => {
      const parapet = parapets[i - 1][k] && parapets[i][k];
      const top = parapet ? height : 0;
      if (parapet) strips.push([[s * (half - width), 0], [s * (half - width), height], [-s, 0], "structure"]);
      // Without a parapet the deck of a road ends where the road does.
      const edge = !parapet && a.spread ? half - width : half;
      strips.push([[s * (half - width), top], [s * edge, top], [0, 1], parapet ? "structure" : surface]);
      strips.push([[s * edge, top], [s * edge, -SLAB], [s, 0], "structure"]);
      strips.push([[s * edge, -SLAB], [s * web, -SLAB - 0.2], [0, -1], "structure"]);
      strips.push([[s * web, -SLAB - 0.2], [s * web, -depth], [s, 0], "structure"]);
    });
    for (const [p, q, [side, up], part] of strips) {
      const out: Vec = [a.left[0] * side, a.left[1] * side, up];
      mesh.quad(beside(a, ...p), beside(a, ...q), beside(b, ...q), beside(b, ...p), out, part);
    }
    // Between a sidewalk and the road beside it.
    if (familyOf(bridge.kind) !== "path") continue;
    ([1, -1] as const).forEach((s, k) => {
      const [from, to] = [gaps[i - 1][k], gaps[i][k]];
      if (!from || !to || (from.width <= 0 && to.width <= 0)) return;
      const at = (f: Frame, gap: Gap, out: number): Vertex => {
        const [x, y] = beside(f, s * (half + out * (Math.max(0, gap.width) + FILL_UNDER)), 0);
        return [x, y, gap.base, gap.offset - FILL_BELOW];
      };
      mesh.quad(at(a, from, 0), at(a, from, 1), at(b, to, 1), at(b, to, 0), [0, 0, 1], "structure");
    });
  }
}

/** Whether it is a track in a road: that has no deck of its own. */
const isInRoad = ({ carried, kind }: Bridge) => carried && familyOf(kind) === "track";

/** The course of the style's lines on a deck, or where it would be: `bare`. */
export function deckRibbon(bridge: Bridge, looks: Ribbon["looks"], bare = false, spread?: Spread): Ribbon {
  const { frames } = framesOf(bridge, spread);
  const sides = sidesOf(bridge.stations);
  const above = isInRoad(bridge) ? ABOVE_OTHER_DECK : ABOVE_DECK;
  const points = frames.map(({ x, y, base, deck }, i) => ({ x, y, base, offset: deck + above, side: sides[i], at: bridge.stations[i].at }));
  if (spread) return { points, looks, whole: true };
  return { points, looks, reach: bare ? undefined : bridge.width / 2 - BRIDGE_PROFILES[bridge.kind].parapet.width };
}

/** The solid stretch at an end of the bridge, walls down into the ground on both sides. */
function addAbutment(mesh: MeshBuilder, frames: Frame[], { stations }: Bridge, at: (s: number) => Frame, [from, to]: [number, number], half: number) {
  const line = [at(from), ...frames.filter((_, i) => stations[i].at > from + 0.5 && stations[i].at < to - 0.5), at(to)];
  const foot = (f: Frame, side: number): Vertex => {
    const [x, y, , , ...grow] = beside(f, side, 0);
    return [x, y, Math.min(f.ground, f.base), -FOOT, ...grow];
  };
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    for (const s of [half, -half]) mesh.quad(foot(a, s), foot(b, s), beside(b, s, -SLAB), beside(a, s, -SLAB), [a.left[0] * s, a.left[1] * s, 0], "structure");
  }
  for (const [f, sign] of [
    [line[0], -1],
    [line[line.length - 1], 1],
  ] as const)
    mesh.quad(foot(f, -half), foot(f, half), beside(f, half, -SLAB), beside(f, -half, -SLAB), [f.dir[0] * sign, f.dir[1] * sign, 0], "structure");
}

/** Round arches on piers between s = 0 and the bridge's length. */
function addArches(mesh: MeshBuilder, bridge: Bridge, at: (s: number) => Frame, height: number, width: number) {
  const bays = Math.max(2, Math.round(bridge.length / Math.min(22, Math.max(12, height * 0.7))));
  const bay = bridge.length / bays;
  const pier = bay * 0.18;
  const radius = (bay - pier) / 2;
  const half = width / 2 - 0.3;
  const crown = -SLAB - 0.8;
  const springing = crown - radius;
  /** Both side walls between two distances, down to an offset at each. */
  const walls = (s0: number, o0: number, s1: number, o1: number) => {
    const [a, b] = [at(s0), at(s1)];
    for (const s of [half, -half]) {
      const sign = Math.sign(s);
      mesh.quad(beside(a, s, o0), beside(b, s, o1), beside(b, s, -SLAB), beside(a, s, -SLAB), [a.left[0] * sign, a.left[1] * sign, 0], "structure");
    }
  };
  for (let i = 0; i < bays; i++) {
    const from = i * bay + pier / 2;
    const curve = (k: number): [number, number] => {
      const angle = Math.PI * (1 - k / ARCH_STEPS);
      return [from + radius * (1 + Math.cos(angle)), springing + radius * Math.sin(angle)];
    };
    for (let k = 0; k < ARCH_STEPS; k++) {
      const [s0, o0] = curve(k);
      const [s1, o1] = curve(k + 1);
      walls(s0, o0, s1, o1);
      const [a, b] = [at(s0), at(s1)];
      const middle = k < ARCH_STEPS / 2 ? 1 : -1; // towards the middle of the opening
      mesh.quad(
        beside(a, -half, o0),
        beside(a, half, o0),
        beside(b, half, o1),
        beside(b, -half, o1),
        [a.dir[0] * middle * 0.1, a.dir[1] * middle * 0.1, -1],
        "structure",
      );
    }
  }
  for (let i = 0; i <= bays; i++) {
    const s = i * bay;
    const [from, to] = [Math.max(0, s - pier / 2), Math.min(bridge.length, s + pier / 2)];
    walls(from, springing, to, springing);
    const f = at(s);
    if (f.base + f.deck + springing > f.ground - FOOT) block(mesh, f, [from - s, to - s], half, springing);
  }
}

/** One vertex list for all bridges, see VERTEX_FLOATS; triangles. Piers keep off the `roads` on the ground where they can. */
export function buildMesh(bridges: Bridge[], roads: Road[] = [], spreadOf: SpreadOf = () => undefined): Float32Array {
  const mesh = new Builder(BRIDGE_PARTS);
  const all = bridges.map((bridge) => {
    const spread = spreadOf(bridge);
    return { bridge, half: spread ? spread.half + BRIDGE_PROFILES[bridge.kind].parapet.width : bridge.width / 2, ...framesOf(bridge, spread) };
  });

  // Tracks and carriageways side by side, ramps joining: no parapet where another deck goes on.
  const cell = 24;
  const grid = new Grid<{ owner: Bridge; half: number; a: Frame; b: Frame }>(cell);
  for (const { bridge, half, frames } of all.filter(({ bridge: { carried, kind } }) => !carried || kind === "path"))
    for (let i = 1; i < frames.length; i++) {
      const [a, b] = [frames[i - 1], frames[i]];
      grid.add((a.x + b.x) / 2, (a.y + b.y) / 2, { owner: bridge, half, a, b });
    }
  const isEdge = (bridge: Bridge, f: Frame, side: number) => {
    const [x, y, base, offset] = beside(f, side, 0);
    for (const { owner, half, a, b } of grid.near(x, y)) {
      if (owner === bridge) continue;
      const { t, d } = closest([x, y], [a.x, a.y], [b.x, b.y]);
      if (d < half + 0.3 && Math.abs(a.base + a.deck + (b.base + b.deck - a.base - a.deck) * t - base - offset) < 1.5) return false;
    }
    return true;
  };

  /** The road to a sidewalk on this side of it, or the sidewalk to a road: one bridge in reality, whatever is drawn between them. */
  const gapTo = (bridge: Bridge, f: Frame, half: number, sign: 1 | -1): Gap | undefined => {
    const family = familyOf(bridge.kind);
    if (family === "track") return;
    let nearest: Gap | undefined;
    for (const { owner, half: other, a, b } of grid.near(f.x, f.y)) {
      if (familyOf(owner.kind) !== (family === "road" ? "path" : "road")) continue;
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      if (Math.abs(dx * f.dir[0] + dy * f.dir[1]) < ALONG * Math.hypot(dx, dy)) continue;
      const { t, d } = closest([f.x, f.y], [a.x, a.y], [b.x, b.y]);
      if (d > (bridge.width + owner.width) / 2 + BESIDE_DECK_M) continue;
      if (((a.x + dx * t - f.x) * f.left[0] + (a.y + dy * t - f.y) * f.left[1]) * sign < ALONG * d) continue;
      const [base, offset] = [a.base + (b.base - a.base) * t, a.deck + (b.deck - a.deck) * t];
      if (Math.abs(base + offset - f.base - f.deck) > 1.5) continue;
      const width = d - half - other;
      if (!nearest || width < nearest.width) nearest = { width, base, offset };
    }
    return nearest;
  };

  /** Whether a track in a road has the road's deck under it. */
  const isOnRoad = (bridge: Bridge, f: Frame) =>
    isInRoad(bridge) &&
    grid.near(f.x, f.y).some(({ owner, half, a, b }) => familyOf(owner.kind) === "road" && closest([f.x, f.y], [a.x, a.y], [b.x, b.y]).d < half - RAIL_M);

  const roadCell = 24;
  const roadGrid = new Grid<{ a: Point; b: Point; width: number }>(roadCell);
  if (bridges.length)
    for (const { points, width } of roads)
      for (let i = 1; i < points.length; i++) {
        const [p, q] = [points[i - 1], points[i]];
        const n = Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 16);
        const on = (k: number): Point => [p[0] + ((q[0] - p[0]) * k) / n, p[1] + ((q[1] - p[1]) * k) / n];
        for (let k = 0; k < n; k++) roadGrid.add(...on(k + 0.5), { a: on(k), b: on(k + 1), width });
      }
  /** Whether a pier at `f` would stand on a road or go through a deck below. */
  const blocked = (bridge: Bridge, f: Frame, halfWidth: number, thick: number, underside: number) =>
    [-halfWidth, 0, halfWidth].some((side) => {
      const p: Point = [f.x - f.dir[1] * side, f.y + f.dir[0] * side];
      const within = (a: Point, b: Point, width: number) => closest(p, a, b).d < width / 2 + thick + PIER_GAP;
      for (const { a, b, width } of roadGrid.near(...p)) if (within(a, b, width)) return true;
      for (const { owner, half, a, b } of grid.near(...p))
        if (owner !== bridge && a.base + a.deck < underside && within([a.x, a.y], [b.x, b.y], half * 2)) return true;
      return false;
    });

  const junctions = new Grid<Point>(3);
  const piers = new Grid<{ point: Point }>(PIER_ROW);
  for (const { bridge, half, frames, at } of all) {
    const profile: BridgeProfile = BRIDGE_PROFILES[bridge.kind];
    const height = Math.max(...frames.map((f) => f.base + f.deck - f.ground));
    // Piers and arches carry the bridge itself, not its approaches.
    const [before, after] = bridge.approach;
    const length = bridge.length - before - after;
    const on = (s: number) => at(before + s);
    const arched = profile.construction === "viaduct" && !bridge.assumed && height >= ARCH_MIN_HEIGHT && length >= ARCH_MIN_LENGTH;
    const { min, max, perHeight } = profile.span;
    const target = Math.min(max, Math.max(min, height * perHeight));
    const spans = length <= profile.freeSpan ? 1 : Math.ceil(length / target);
    const depth = arched ? SLAB + 0.8 : Math.min(profile.depth ?? 3, Math.max(1.2, length / spans / 18));

    const gaps = frames.map((f): [Gap | undefined, Gap | undefined] => [gapTo(bridge, f, half, 1), gapTo(bridge, f, half, -1)]);
    addDeck(
      mesh,
      bridge,
      frames,
      half,
      depth,
      frames.map((f, i) => {
        const s = bridge.stations[i].at;
        const low = (s < before || s > bridge.length - after) && f.base + f.deck - f.ground < PARAPET_FROM;
        return [!low && !gaps[i][0] && isEdge(bridge, f, half), !low && !gaps[i][1] && isEdge(bridge, f, -half)];
      }),
      frames.map((f) => isOnRoad(bridge, f)),
      gaps,
    );

    if (bridge.carried) continue;
    const hangs = profile.hangsFrom !== undefined && height > profile.hangsFrom;
    if (arched) addArches(mesh, { ...bridge, length }, on, height, half * 2);
    else {
      let standing = 0; // where the last pier stands
      for (let i = 0; i <= spans && !hangs; i++) {
        const end = i === 0 ? 0 : i === spans ? 1 : undefined;
        if (end !== undefined && bridge.abutment[end]) continue;
        let place = (length * i) / spans;
        let f = on(place);
        const placed = piers.near(f.x, f.y);
        // A junction is the end of several bridges, its pier stands once.
        if (end !== undefined) {
          const { x, y } = f;
          if (junctions.near(x, y).some((p) => Math.hypot(p[0] - x, p[1] - y) < 3)) continue;
          junctions.add(x, y, [x, y]);
        }
        const reach = (length / spans) * 0.4;
        // Bridges side by side have their piers in one row across.
        if (end === undefined) {
          const shifts = placed.map(({ point }) => {
            const [dx, dy] = [point[0] - f.x, point[1] - f.y];
            return { along: dx * f.dir[0] + dy * f.dir[1], across: Math.abs(dy * f.dir[0] - dx * f.dir[1]) };
          });
          const row = shifts.filter((s) => Math.abs(s.along) < reach && s.across < PIER_ROW).sort((a, b) => Math.abs(a.along) - Math.abs(b.along))[0];
          if (row) f = on((place += row.along));
        }
        const clear = f.base + f.deck - depth - f.ground;
        if (clear < PIER_MIN_HEIGHT) continue;
        const thick = Math.min(3, Math.max(1.2, clear / 14)) / 2;
        const shaft = half * 0.4;
        const isFree = (g: Frame) => !blocked(bridge, g, shaft * 1.15, thick, g.base + g.deck - depth - 1);
        if (!isFree(f)) {
          // The nearest free place along the bridge. None: do without the pier if the span allows, else let it stand.
          let free: number | undefined;
          for (let d = PIER_STEP; d <= reach && free === undefined; d += PIER_STEP)
            free = [place + d, place - d].find((p) => p >= 0 && p <= length && isFree(on(p)));
          if (free === undefined && (length * Math.min(spans, i + 1)) / spans - standing <= max) continue;
          if (free !== undefined) f = on((place = free));
        }
        standing = place;
        piers.add(f.x, f.y, { point: [f.x, f.y] });
        const cap = Math.min(1.5, clear / 3);
        block(mesh, f, [-thick, thick], half * 0.6, -depth, -depth - cap, shaft);
        block(mesh, f, [-thick, thick], shaft, -depth - cap, undefined, shaft * 1.15);
      }
    }
    // Abutments: the deck's ends stand on a wall into the ground.
    const deep = Math.min(3, length / 3);
    if (bridge.abutment[0]) addAbutment(mesh, frames, bridge, at, [0, before + deep], half - 0.1);
    if (bridge.abutment[1]) addAbutment(mesh, frames, bridge, at, [bridge.length - after - deep, bridge.length], half - 0.1);
  }
  return mesh.result();
}
