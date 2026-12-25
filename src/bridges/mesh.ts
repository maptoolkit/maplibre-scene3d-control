import { closest, Grid, type Bridge } from "./network";
import type { Span } from "./spans";
import { BRIDGE_PROFILES, type BridgePart, type BridgeProfile, type Point, type Road } from "./types";

/** The parts in the order of their index in the vertices. */
export const BRIDGE_PARTS: readonly BridgePart[] = ["structure", "motorway", "ramp", "ballast", "rail", "path"];
/** Floats per vertex: x, y, base (scales with the terrain's exaggeration), offset (does not), normal, part. */
export const VERTEX_FLOATS = 8;

/** The deck lies this far above its ends' ground, so that it does not flicker with the terrain. */
const LIFT = 0.15;
/** A major road lies this much above the ramps and half as much above the minor roads that join it, so that its surface wins where they overlap. */
const LIFT_OVER_RAMP = 0.15;
/** Thickness of the deck slab at its edge. */
const SLAB = 0.5;
/** Piers and abutments reach this far into the ground, for slopes and for coarser terrain farther away. */
const FOOT = 4;
/** An arched viaduct needs this height above the ground, and this length. */
const ARCH_MIN_HEIGHT = 10;
const ARCH_MIN_LENGTH = 40;
const ARCH_STEPS = 8;
/** Piers of bridges this close to each other (m) stand in line. */
const PIER_ROW = 30;
/** Between a pier and the edge of a road or a deck it stands beside (m). */
const PIER_GAP = 0.5;
/** Steps (m) in which a pier moves along its bridge to find a free place. */
const PIER_STEP = 2;
/** Below this height above the ground a pier would not show. */
const PIER_MIN_HEIGHT = 2;

/** Distance (m) between the hangers of an arch or a suspension bridge, and between stay cables at most. */
const HANGERS_M = 14;
/** Room (m) that beams across the deck leave above it. */
const HEADROOM = 7;

/** A vertex before it has a normal: `z` in two parts, see VERTEX_FLOATS. */
type Vertex = [x: number, y: number, base: number, offset: number];
type Vec = [number, number, number];

/** The bridge at some distance along it: position, direction, the way to its left, heights. */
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
}

class MeshBuilder {
  private data = new Float32Array(1 << 16);
  private length = 0;

  /** Two triangles a-b-c-d, lit from the side `out` points to. */
  quad(a: Vertex, b: Vertex, c: Vertex, d: Vertex, out: Vec, part: BridgePart) {
    // The diagonals: unlike two sides they give a normal when one side has no length.
    const [ux, uy, uz] = [c[0] - a[0], c[1] - a[1], c[2] + c[3] - a[2] - a[3]];
    const [vx, vy, vz] = [d[0] - b[0], d[1] - b[1], d[2] + d[3] - b[2] - b[3]];
    const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const length = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (length < 1e-6) return;
    const scale = (nx * out[0] + ny * out[1] + nz * out[2] < 0 ? -1 : 1) / length;
    if (this.length + 6 * VERTEX_FLOATS > this.data.length) {
      const grown = new Float32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    const index = BRIDGE_PARTS.indexOf(part);
    const { data } = this;
    const add = (p: Vertex) => {
      let n = this.length;
      data[n++] = p[0];
      data[n++] = p[1];
      data[n++] = p[2];
      data[n++] = p[3];
      data[n++] = nx * scale;
      data[n++] = ny * scale;
      data[n++] = nz * scale;
      data[n++] = index;
      this.length = n;
    };
    add(a);
    add(b);
    add(c);
    add(a);
    add(c);
    add(d);
  }

  /** The vertices so far. */
  result(): Float32Array {
    return this.data.slice(0, this.length);
  }
}

/** Distances from the bridge's axis (left positive) and offsets from the deck, joined by a face from station to station. */
type Strip = [from: [side: number, offset: number], to: [side: number, offset: number], out: [side: number, up: number], part: BridgePart];

/** The bridge at every distance along it. */
function framesOf(bridge: Bridge): { frames: Frame[]; at: (distance: number) => Frame } {
  const { stations } = bridge;
  const unit = (i: number): Point => {
    const [a, b] = [stations[i], stations[i + 1]];
    const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return [(b.x - a.x) / d, (b.y - a.y) / d];
  };
  const frames = stations.map((s, i): Frame => {
    const before = unit(Math.max(0, i - 1));
    const after = unit(Math.min(stations.length - 2, i));
    const sum: Point = [before[0] + after[0], before[1] + after[1]];
    const l = Math.hypot(...sum);
    const dir: Point = l > 0.1 ? [sum[0] / l, sum[1] / l] : after;
    const miter = 1 / Math.max(0.6, dir[0] * after[0] + dir[1] * after[1]);
    return {
      x: s.x,
      y: s.y,
      dir,
      left: [-dir[1] * miter, dir[0] * miter],
      ground: s.ground,
      base: s.base,
      deck: s.camber + LIFT + (bridge.ramp ? 0 : !bridge.carried && BRIDGE_PROFILES[bridge.kind].surface === "ramp" ? LIFT_OVER_RAMP / 2 : LIFT_OVER_RAMP),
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
    };
  };
  return { frames, at };
}

/** A point beside the axis: on the deck's height plus `offset`. */
const beside = (f: Frame, side: number, offset: number): Vertex => [f.x + f.left[0] * side, f.y + f.left[1] * side, f.base, f.deck + offset];

/** An upright block across the bridge at `f`, from `top` under the deck down to `bottom` (undefined: into the ground). */
function block(mesh: MeshBuilder, f: Frame, along: [number, number], halfWidth: number, top: number, bottom?: number, bottomHalfWidth = halfWidth) {
  const corner = (u: number, v: number, low: boolean): Vertex => {
    const side = v * (low ? bottomHalfWidth : halfWidth);
    const [x, y] = [f.x + f.dir[0] * u - f.dir[1] * side, f.y + f.dir[1] * u + f.dir[0] * side];
    if (!low) return [x, y, f.base, f.deck + top];
    return bottom === undefined ? [x, y, Math.min(f.ground, f.base), -FOOT] : [x, y, f.base, f.deck + bottom];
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
function addDeck(mesh: MeshBuilder, bridge: Bridge, frames: Frame[], depth: number, parapets: [left: boolean, right: boolean][]) {
  const profile: BridgeProfile = BRIDGE_PROFILES[bridge.kind];
  const half = bridge.width / 2;
  const { height, width } = profile.parapet;
  const surface = (bridge.ramp && profile.ramp?.surface) || profile.surface;
  const web = half * 0.6;
  const common: Strip[] = [
    [[-half + width, 0], [half - width, 0], [0, 1], surface],
    [[-web, -depth], [web, -depth], [0, -1], "structure"],
  ];
  // Tracks in a road are only rails.
  const railsOnly = bridge.carried && !!profile.gauge;
  if (railsOnly) common.length = 0;
  if (profile.gauge) {
    for (const x of [-profile.gauge / 2, profile.gauge / 2]) {
      common.push([[x - 0.15, 0.2], [x + 0.15, 0.2], [0, 1], "rail"]);
      common.push([[x - 0.15, 0], [x - 0.15, 0.2], [-1, 0], "rail"], [[x + 0.15, 0], [x + 0.15, 0.2], [1, 0], "rail"]);
    }
  }
  for (let i = 1; i < frames.length; i++) {
    const [a, b] = [frames[i - 1], frames[i]];
    const strips = [...common];
    ([1, -1] as const).forEach((s, k) => {
      if (railsOnly) return;
      const parapet = parapets[i - 1][k] && parapets[i][k];
      const top = parapet ? height : 0;
      if (parapet) strips.push([[s * (half - width), 0], [s * (half - width), height], [-s, 0], "structure"]);
      strips.push([[s * (half - width), top], [s * half, top], [0, 1], parapet ? "structure" : surface]);
      strips.push([[s * half, top], [s * half, -SLAB], [s, 0], "structure"]);
      strips.push([[s * half, -SLAB], [s * web, -SLAB - 0.2], [0, -1], "structure"]);
      strips.push([[s * web, -SLAB - 0.2], [s * web, -depth], [s, 0], "structure"]);
    });
    for (const [p, q, [side, up], part] of strips) {
      const out: Vec = [a.left[0] * side, a.left[1] * side, up];
      mesh.quad(beside(a, ...p), beside(a, ...q), beside(b, ...q), beside(b, ...p), out, part);
    }
  }
}

/** A square bar from `p` to `q`, `a` and `b` being half its thickness in two directions. */
function bar(mesh: MeshBuilder, p: Vertex, q: Vertex, a: Vec, b: Vec, part: BridgePart = "structure") {
  const corner = (v: Vertex, i: number, j: number): Vertex => [v[0] + a[0] * i + b[0] * j, v[1] + a[1] * i + b[1] * j, v[2], v[3] + a[2] * i + b[2] * j];
  for (const s of [1, -1]) {
    mesh.quad(corner(p, s, -1), corner(q, s, -1), corner(q, s, 1), corner(p, s, 1), [a[0] * s, a[1] * s, a[2] * s], part);
    mesh.quad(corner(p, -1, s), corner(q, -1, s), corner(q, 1, s), corner(p, 1, s), [b[0] * s, b[1] * s, b[2] * s], part);
  }
}

/** The arches, or the pylons and cables, of a long span, as far as the bridge is loaded. */
function addSpan(mesh: MeshBuilder, bridge: Bridge, at: (s: number) => Frame, span: Span, depth: number) {
  const { form, from, to, bays, planes, reach } = span;
  const isLoaded = (s: number) => s >= -1 && s <= bridge.length + 1;
  const across = (f: Frame, half: number): Vec => [-f.dir[1] * half, f.dir[0] * half, 0];
  const along = (f: Frame, half: number): Vec => [f.dir[0] * half, f.dir[1] * half, 0];
  const up = (half: number): Vec => [0, 0, half];
  const small = BRIDGE_PROFILES[bridge.kind].surface === "path";
  const sides = [planes[0], planes[1] === undefined ? undefined : -planes[1]].filter((s) => s !== undefined);
  /** A beam across the group of decks, the part of it over this one. */
  const beam = (f: Frame, offset: number, half: number) => bar(mesh, beside(f, -reach[1], offset), beside(f, reach[0], offset), along(f, half), up(half));

  if (form === "arch" || form === "deck-arch") {
    const above = form === "arch";
    const width = (to - from) / bays;
    const rise = above ? width / 6 : span.rise;
    const crown = above ? 0 : -depth - 0.8 - rise;
    const thick = Math.max(0.5, width / 160);
    const steps = Math.max(8, 2 * Math.round(width / HANGERS_M / 2));
    const ribs = above ? sides.map((s) => s + Math.sign(s) * thick) : [bridge.width * 0.3, -bridge.width * 0.3];
    for (let bay = 0; bay < bays; bay++) {
      const curve = (k: number) => ({ s: from + (bay + k / steps) * width, o: crown + (4 * rise * k * (steps - k)) / steps ** 2 });
      for (let k = 0; k < steps; k++) {
        const [p, q] = [curve(k), curve(k + 1)];
        if (!isLoaded(p.s) || !isLoaded(q.s)) continue;
        const [a, b] = [at(p.s), at(q.s)];
        for (const side of ribs) {
          bar(mesh, beside(a, side, p.o), beside(b, side, q.o), across(a, thick), up(thick * 1.2));
          if (!k) continue;
          if (above) bar(mesh, beside(a, side, 0), beside(a, side, p.o), across(a, 0.15), along(a, 0.15));
          else if (p.o < -depth - 1) bar(mesh, beside(a, side, p.o), beside(a, side, -depth), across(a, thick * 0.7), along(a, thick * 0.7));
        }
        if (above && k % 2 === 0 && p.o > HEADROOM) beam(a, p.o, thick * 0.6);
      }
    }
    return;
  }
  if (form === "hung") return;

  const main = to - from;
  const height = form === "stayed" ? main / 4.5 : Math.max(small ? 4 : HEADROOM + 3, main / (small ? 14 : 9));
  const thick = small ? 0.4 : Math.min(3, Math.max(1.2, height / 28));
  const legs = sides.map((s) => s + Math.sign(s) * (thick + 0.1));
  for (const [s, back] of [
    [from, -1],
    [to, 1],
  ]) {
    const foot = at(s);
    if (isLoaded(s)) {
      for (const side of legs) {
        const top = beside(foot, side, height + thick);
        const [x, y] = top;
        bar(mesh, [x, y, Math.min(foot.ground, foot.base), -FOOT], top, across(foot, thick), along(foot, thick * 1.2));
        bar(mesh, beside(foot, side - thick, height + thick), beside(foot, side + thick, height + thick), along(foot, thick * 1.2), up(0.01));
      }
      beam(foot, height - thick, thick * 0.8);
      if (!small) beam(foot, -depth - thick * 0.8, thick * 0.8);
    }
    const behind = back < 0 ? from : bridge.length - to;
    for (const side of legs) {
      const cable = (s0: number, o0: number, s1: number, o1: number, half: number) => {
        if (!isLoaded(s0) || !isLoaded(s1)) return;
        const [a, b] = [at(s0), at(s1)];
        bar(mesh, beside(a, side, o0), beside(b, side, o1), across(a, half), up(half));
      };
      if (form === "stayed") {
        const n = Math.max(4, Math.min(12, Math.round(main / 2 / HANGERS_M)));
        for (let k = 1; k <= n; k++) {
          const high = height * (0.7 + (0.28 * k) / n);
          cable(s, high, s - (back * (main / 2) * k) / (n + 0.4), 0, 0.25);
          cable(s, high, s + (back * Math.min(main / 2, behind) * k) / n, 0, 0.25);
        }
        continue;
      }
      const half = small ? 0.15 : Math.max(0.35, main / 2500);
      const low = small ? 1.2 : 2;
      const n = Math.max(4, Math.round(main / 2 / (small ? 8 : HANGERS_M)));
      const curve = (k: number) => low + (height - low) * (1 - k / n) ** 2;
      for (let k = 0; k < n; k++) {
        const place = (i: number) => s - (back * (main / 2) * i) / n;
        cable(place(k), curve(k), place(k + 1), curve(k + 1), half);
        if (k && isLoaded(place(k))) {
          const f = at(place(k));
          bar(mesh, beside(f, side, 0), beside(f, side, curve(k)), across(f, half * 0.4), along(f, half * 0.4));
        }
      }
      // Down to the deck behind the pylon, or where the bridge ends there into the ground beyond.
      const anchor = Math.min(behind, main * 0.35);
      if (anchor >= height) cable(s, height, s + back * anchor, 0, half);
      else if (isLoaded(s) && bridge.abutment[back < 0 ? 0 : 1]) {
        const end = at(back < 0 ? 0 : bridge.length);
        const [x, y, base, offset] = beside(end, side, 0);
        const past = height * 1.5;
        bar(mesh, beside(foot, side, height), [x + end.dir[0] * past * back, y + end.dir[1] * past * back, base, offset - 1], across(end, half), up(half));
      }
    }
  }
}

/** Round arches on piers between s = 0 and the bridge's length. */
function addArches(mesh: MeshBuilder, bridge: Bridge, at: (s: number) => Frame, height: number) {
  const bays = Math.max(2, Math.round(bridge.length / Math.min(22, Math.max(12, height * 0.7))));
  const bay = bridge.length / bays;
  const pier = bay * 0.18;
  const radius = (bay - pier) / 2;
  const half = bridge.width / 2 - 0.3;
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

/** Where a bridge has piers, evenly spaced on both sides of a long span; `reach` is how far (m) one may move. */
function pierPlaces(length: number, spansIn: (length: number) => number, span?: Span): { at: number; reach: number; end?: 0 | 1; fixed?: boolean }[] {
  const places: ReturnType<typeof pierPlaces> = [];
  const row = (from: number, to: number) => {
    const n = spansIn(to - from);
    const reach = ((to - from) / n) * 0.4;
    for (let i = 0; i <= n; i++) {
      const at = from + ((to - from) * i) / n;
      // What is beside the span is the span's to place.
      if (span && ((i === 0 && from > 0) || (i === n && to < length))) continue;
      places.push({ at, reach, end: i === 0 && from === 0 ? 0 : i === n && to === length ? 1 : undefined });
    }
  };
  if (!span) {
    row(0, length);
    return places;
  }
  if (span.from > 1) row(0, Math.min(span.from, length));
  if (span.form === "arch" || span.form === "deck-arch")
    for (let i = 0; i <= span.bays; i++) {
      const at = span.from + ((span.to - span.from) * i) / span.bays;
      if (at >= 0 && at <= length) places.push({ at, reach: 0, fixed: true, end: at < 1 ? 0 : at > length - 1 ? 1 : undefined });
    }
  if (span.to < length - 1) row(Math.max(0, span.to), length);
  return places;
}

/** One vertex list for all bridges, see VERTEX_FLOATS; triangles. Piers keep off the `roads` on the ground where they can. */
export function buildMesh(bridges: Bridge[], roads: Road[] = [], longSpans: Map<Bridge, Span> = new Map()): Float32Array {
  const mesh = new MeshBuilder();
  const all = bridges.map((bridge) => ({ bridge, ...framesOf(bridge) }));

  // Tracks and carriageways side by side, ramps joining: no parapet where another deck goes on.
  const cell = 24;
  const grid = new Grid<{ owner: Bridge; a: Frame; b: Frame }>(cell);
  for (const { bridge, frames } of all.filter(({ bridge: { carried, kind } }) => !carried || kind === "path"))
    for (let i = 1; i < frames.length; i++) {
      const [a, b] = [frames[i - 1], frames[i]];
      grid.add((a.x + b.x) / 2, (a.y + b.y) / 2, { owner: bridge, a, b });
    }
  const isEdge = (bridge: Bridge, f: Frame, side: number) => {
    const [x, y, base, offset] = beside(f, side, 0);
    for (const { owner, a, b } of grid.near(x, y)) {
      if (owner === bridge) continue;
      const { t, d } = closest([x, y], [a.x, a.y], [b.x, b.y]);
      if (d < owner.width / 2 + 0.3 && Math.abs(a.base + a.deck + (b.base + b.deck - a.base - a.deck) * t - base - offset) < 1.5) return false;
    }
    return true;
  };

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
      for (const { owner, a, b } of grid.near(...p))
        if (owner !== bridge && a.base + a.deck < underside && within([a.x, a.y], [b.x, b.y], owner.width)) return true;
      return false;
    });

  const junctions = new Grid<Point>(3);
  const piers = new Grid<{ point: Point }>(PIER_ROW);
  for (const { bridge, frames, at } of all) {
    const profile: BridgeProfile = BRIDGE_PROFILES[bridge.kind];
    const half = bridge.width / 2;
    const span = longSpans.get(bridge);
    const height = Math.max(...frames.map((f) => f.base + f.deck - f.ground));
    const arched = profile.construction === "viaduct" && !span && height >= ARCH_MIN_HEIGHT && bridge.length >= ARCH_MIN_LENGTH;
    const { min, max, perHeight } = profile.span;
    const target = Math.min(max, Math.max(min, height * perHeight));
    const spansIn = (length: number) => (length <= profile.freeSpan ? 1 : Math.ceil(length / target));
    const spans = spansIn(bridge.length);
    const depth = arched ? SLAB + 0.8 : Math.min(profile.depth ?? 3, Math.max(1.2, bridge.length / spans / 18));

    addDeck(
      mesh,
      bridge,
      frames,
      depth,
      frames.map((f) => [isEdge(bridge, f, half), isEdge(bridge, f, -half)]),
    );

    if (bridge.carried) continue;
    if (span) addSpan(mesh, bridge, at, span, depth);
    if (arched) addArches(mesh, bridge, at, height);
    else {
      let standing = 0; // where the last pier stands
      const places = pierPlaces(bridge.length, spansIn, span);
      for (const [i, { end, reach, fixed, ...pier }] of places.entries()) {
        if (end !== undefined && bridge.abutment[end]) continue;
        let place = pier.at;
        let f = at(place);
        const placed = piers.near(f.x, f.y);
        // A junction is the end of several bridges, its pier stands once.
        if (end !== undefined) {
          const { x, y } = f;
          if (junctions.near(x, y).some((p) => Math.hypot(p[0] - x, p[1] - y) < 3)) continue;
          junctions.add(x, y, [x, y]);
        }
        // Bridges side by side have their piers in one row across.
        if (end === undefined && !fixed) {
          const shifts = placed.map(({ point }) => {
            const [dx, dy] = [point[0] - f.x, point[1] - f.y];
            return { along: dx * f.dir[0] + dy * f.dir[1], across: Math.abs(dy * f.dir[0] - dx * f.dir[1]) };
          });
          const row = shifts.filter((s) => Math.abs(s.along) < reach && s.across < PIER_ROW).sort((a, b) => Math.abs(a.along) - Math.abs(b.along))[0];
          if (row) f = at((place += row.along));
        }
        const clear = f.base + f.deck - depth - f.ground;
        if (clear < PIER_MIN_HEIGHT) continue;
        const thick = Math.min(3, Math.max(1.2, clear / 14)) / 2;
        const shaft = half * 0.4;
        const isFree = (g: Frame) => !blocked(bridge, g, shaft * 1.15, thick, g.base + g.deck - depth - 1);
        if (!fixed && !isFree(f)) {
          // The nearest free place along the bridge. None: do without the pier if the span allows, else let it stand.
          let free: number | undefined;
          for (let d = PIER_STEP; d <= reach && free === undefined; d += PIER_STEP)
            free = [place + d, place - d].find((p) => p >= 0 && p <= bridge.length && isFree(at(p)));
          if (free === undefined && places[Math.min(places.length - 1, i + 1)].at - standing <= max) continue;
          if (free !== undefined) f = at((place = free));
        }
        standing = place;
        piers.add(f.x, f.y, { point: [f.x, f.y] });
        const cap = Math.min(1.5, clear / 3);
        block(mesh, f, [-thick, thick], half * 0.6, -depth, -depth - cap, shaft);
        block(mesh, f, [-thick, thick], shaft, -depth - cap, undefined, shaft * 1.15);
      }
    }
    // Abutments: the deck's ends stand on a wall into the ground.
    const deep = Math.min(3, bridge.length / 3);
    if (bridge.abutment[0]) block(mesh, at(0), [0, deep], half - 0.1, -SLAB);
    if (bridge.abutment[1]) block(mesh, at(bridge.length), [-deep, 0], half - 0.1, -SLAB);
  }
  return mesh.result();
}
