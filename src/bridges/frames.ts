import type { MeshBuilder as Builder, Vec, Vertex } from "../mesh";
import { familyOf, rising, type Bridge } from "./network";
import { BRIDGE_PROFILES, type BridgePart, type Point } from "./types";

/** The parts in the order of their index in the vertices. */
export const BRIDGE_PARTS: readonly BridgePart[] = ["structure", "motorway", "ramp", "ballast", "path", "steel"];
export type MeshBuilder = Builder<BridgePart>;

/** The deck lies this far above its ends' ground, so that it does not flicker with the terrain. */
const LIFT = 0.15;
/** A major road lies this much above the ramps and half as much above the minor roads that join it, so that its surface wins where they overlap. */
const LIFT_OVER_RAMP = 0.15;
/** Tracks on the bridge of a road lie lower than it: where the style draws the road wider than it is, that covers their edge. */
const LIFT_ON_ROAD = 0.04;
/** Thickness of the deck slab at its edge. */
export const SLAB = 0.5;
/** Piers and abutments reach this far into the ground, for slopes and for coarser terrain farther away. */
export const FOOT = 4;
/** At an abutment the deck lies this far under the terrain, so that it comes out of it instead of ending in a step. */
const SUNK = 0.1;
/** ... and one that is not as wide as the style's road is narrower there by this share. */
const NARROWED = 0.12;

/** The width of a road's deck comes from the style and changes with the zoom: `half` (m) now, and which one it is. */
export interface Spread {
  half: number;
  index: number;
}
export type SpreadOf = (bridge: Bridge) => Spread | undefined;

/** The bridge at some distance along it: position, direction, the way to its left, heights. */
export interface Frame {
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

/** Over this length (m) a deck gets as wide as the road at its end. */
const FLARE_M = 30;
/** How many times as wide as elsewhere a deck is at some distance along it. */
export function flareAt({ flare, length }: Bridge, at: number): number {
  if (!flare) return 1;
  const over = Math.min(FLARE_M, length / 2);
  return flare.reduce((sum, f, end) => {
    const t = Math.max(0, 1 - (end ? length - at : at) / over);
    return sum + (f - 1) * t * t * (3 - 2 * t);
  }, 1);
}

/** A bridge at each of its stations, and at every distance along it. */
export interface Course {
  frames: Frame[];
  at: (distance: number) => Frame;
}

export function framesOf(bridge: Bridge, spread?: Spread): Course {
  const { stations } = bridge;
  const unit = (i: number): Point => {
    const [a, b] = [stations[i], stations[i + 1]];
    const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return [(b.x - a.x) / d, (b.y - a.y) / d];
  };
  const { surface } = BRIDGE_PROFILES[bridge.kind];
  // A path beside a road overlaps its deck: a sidewalk on top of it.
  const lift = bridge.ramp ? 0 : bridge.carried && surface === "path" ? LIFT_OVER_RAMP * 2 : surface === "ramp" ? LIFT_OVER_RAMP / 2 : LIFT_OVER_RAMP;
  const isTrack = familyOf(bridge.kind) === "track";
  const frames = stations.map((s, i): Frame => {
    const before = unit(Math.max(0, i - 1));
    const after = unit(Math.min(stations.length - 2, i));
    const sum: Point = [before[0] + after[0], before[1] + after[1]];
    const l = Math.hypot(...sum);
    const dir: Point = l > 0.1 ? [sum[0] / l, sum[1] / l] : after;
    const up = rising(bridge, s.at);
    // Narrower where it comes out of the terrain: no corners beside the road, which the style may draw narrower.
    const miter = (flareAt(bridge, s.at) * (spread ? 1 : 1 - NARROWED * (1 - up))) / Math.max(0.6, dir[0] * after[0] + dir[1] * after[1]);
    return {
      x: s.x,
      y: s.y,
      dir,
      left: [-dir[1] * miter, dir[0] * miter],
      ground: s.ground,
      base: s.base,
      deck: s.camber - SUNK + (LIFT + (isTrack && s.host && familyOf(s.host.kind) === "road" ? LIFT_ON_ROAD : lift) + SUNK) * up,
      spread,
    };
  });
  // Asked for places in a row: from the last one on, or from the start if it is before that.
  let i = 0;
  const at = (distance: number): Frame => {
    if (!(stations[i].at < distance)) i = 0;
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
export function beside(f: Frame, side: number, offset: number): Vertex {
  const { left, spread } = f;
  const x = f.x + left[0] * side;
  const y = f.y + left[1] * side;
  if (!spread) return [x, y, f.base, f.deck + offset, 0, 0, 0];
  const share = shareOf(spread, side);
  return [x, y, f.base, f.deck + offset, left[0] * share, left[1] * share, spread.index];
}
const shareOf = ({ half }: Spread, side: number) => Math.max(-1, Math.min(1, side / half));

/** How a point beside the axis moves as the deck gets wider: the edges with it, what is farther in by its share. */
export function growth({ spread }: Frame, left: Point, side: number): [number, number, number] {
  if (!spread) return [0, 0, 0];
  const share = shareOf(spread, side);
  return [left[0] * share, left[1] * share, spread.index];
}

/** An upright block across the bridge at `f`, from `top` under the deck down to `bottom` (undefined: into the ground). */
export function block(mesh: MeshBuilder, f: Frame, along: [number, number], halfWidth: number, top: number, bottom?: number, bottomHalfWidth = halfWidth) {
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
