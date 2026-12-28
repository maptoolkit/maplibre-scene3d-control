import { bar, finish, MeshBuilder as Builder, type Steps, type Vec, type Vertex } from "../mesh";
import { beside, block, BRIDGE_PARTS, flareAt, FOOT, framesOf, SLAB, type Course, type Frame, type MeshBuilder, type Spread, type SpreadOf } from "./frames";
import { BESIDE_DECK_M, closestWithin, familyOf, Grid, type Bridge, type Family, type Station } from "./network";
import { levelOf, sharesOutline } from "./groups";
import { sidesOf, type Ribbon } from "../styleLines";
import { placeTowers, runsOf, type Run, type Towers } from "./structures";
import { addShared, onEdge, isDeckTruss, trussHeight, type Deck } from "./superstructure";
import { BRIDGE_PROFILES, type BridgeProfile, type BridgeStructure, type Point, type Road } from "./types";

/** The style's lines lie this far above the deck. */
const ABOVE_DECK = 0.03;
/** ... of another bridge, whose heights are its own. */
const ABOVE_OTHER_DECK = 0.25;
/** Along the approach the deck has a parapet only where it stands at least this high above the ground. */
const PARAPET_FROM = 0.8;
/** An arched viaduct needs this height above the ground, and this length. */
const ARCH_MIN_HEIGHT = 10;
const ARCH_MIN_LENGTH = 40;
const ARCH_STEPS = 8;
/** Between the top of an arch and the deck's surface (m). */
const ARCH_CROWN = SLAB + 0.8;
/** Where OSM says arch, the arches are flat and wide: this many times as wide as high, within these limits (m). */
const FLAT_ARCH = { perHeight: 3.2, min: 8, max: 45 };
/** One arch spans a valley up to this many times as wide as deep, from this depth on (m). */
const WIDE_ARCH = 8;
const WIDE_ARCH_FROM = 18;
/** The spans of a truss, a third of its length within these limits (m). */
const TRUSS_SPAN = { min: 60, max: 110 };
/** Low walkways and rope bridges have a slab as thin as this (m) and no parapet. */
const THIN: readonly (BridgeStructure | undefined)[] = ["boardwalk", "simple-suspension"];
const THIN_SLAB = 0.15;
/** Posts of a boardwalk, bents of a trestle, pontoons: one every so many metres. */
const POSTS_EVERY = 4;
const BENTS_EVERY = 8;
const PONTOONS_EVERY = 30;
/** A pontoon stands this high over the water (m). */
const PONTOON = 1.3;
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
/** The piers under several ways side by side have a shaft for every so many metres of their width. */
const SHAFT_EVERY = 10;
/** Ways on one bridge are found this far (m) from its main one. */
const HOST_CELL = 40;
/** Lines closer than this (m) do not lie side by side. */
const SAME_LINE = 0.5;
/** Steps (m) in which a pier moves along its bridge to find a free place. */
const PIER_STEP = 2;
/** Below this height above the ground a pier would not show. */
const PIER_MIN_HEIGHT = 2;

/** From the edge of a deck to that of the road or sidewalk beside it, and the height of that one. */
interface Gap {
  width: number;
  base: number;
  offset: number;
  /** Whether the bridge that has the gap fills it: only one of the two does. */
  fills: boolean;
  /** False if what is there is not on the same bridge, or higher or lower. */
  isBeside: boolean;
}
type Gaps = [left: Gap | undefined, right: Gap | undefined];

/** The deck of a road ends this much (m) farther in where it has no parapet. */
const rimOf = ({ spread }: Frame, { kind }: Bridge) => (spread ? BRIDGE_PROFILES[kind].parapet.width : 0);

const SIDES = [1, -1] as const;
const UP: Vec = [0, 0, 1];
const DOWN: Vec = [0, 0, -1];

/** Deck, girder, parapets and rails: a cross-section drawn along the bridge. */
function addDeck(
  mesh: MeshBuilder,
  bridge: Bridge,
  frames: Frame[],
  half: number,
  depth: number,
  parapets: [left: boolean, right: boolean][],
  onRoad: boolean[],
  gaps: Gaps[],
  slab: number,
) {
  const profile: BridgeProfile = BRIDGE_PROFILES[bridge.kind];
  const { height, width } = profile.parapet;
  const surface = (bridge.ramp && profile.ramp?.surface) || profile.surface;
  const web = half * 0.6;
  const lip = Math.min(0.2, depth - slab);
  /** The corners of the cross-section on the left (1) or right (-1), from the middle of the surface outwards and down to the girder. */
  const sectionOf = (f: Frame, s: 1 | -1, parapet: boolean) => {
    const top = parapet ? height : 0;
    // Without a parapet the deck of a road ends where the road does.
    const edge = !parapet && f.spread ? half - width : half;
    const surface = beside(f, s * (half - width), 0);
    return {
      parapet,
      surface,
      inner: parapet ? beside(f, s * (half - width), height) : surface,
      top: beside(f, s * edge, top),
      slab: beside(f, s * edge, -slab),
      lip: beside(f, s * web, -slab - lip),
      girder: beside(f, s * web, -depth),
    };
  };
  type Section = ReturnType<typeof sectionOf>;
  /** ... at the last frame, for the next stretch. */
  let last: [i: number, left: Section, right: Section] | undefined;
  for (let i = 1; i < frames.length; i++) {
    const [a, b] = [frames[i - 1], frames[i]];
    // Tracks in a road are only the style's line on its deck, but the road may be drawn too narrow for them.
    if (onRoad[i - 1] && onRoad[i]) continue;
    const from = SIDES.map((s, k) => {
      const parapet = parapets[i - 1][k] && parapets[i][k];
      const known = last?.[0] === i - 1 ? last[(k + 1) as 1 | 2] : undefined;
      return known?.parapet === parapet ? known : sectionOf(a, s, parapet);
    });
    const to = SIDES.map((s, k) => sectionOf(b, s, from[k].parapet));
    last = [i, to[0], to[1]];
    mesh.quad(from[1].surface, from[0].surface, to[0].surface, to[1].surface, UP, surface);
    mesh.quad(from[1].girder, from[0].girder, to[0].girder, to[1].girder, DOWN, "structure");
    for (const k of [0, 1]) {
      const [p, q, s] = [from[k], to[k], SIDES[k]];
      const out: Vec = [a.left[0] * s, a.left[1] * s, 0];
      if (p.parapet) mesh.quad(p.surface, p.inner, q.inner, q.surface, [-out[0], -out[1], 0], "structure");
      mesh.quad(p.inner, p.top, q.top, q.inner, UP, p.parapet ? "structure" : surface);
      mesh.quad(p.top, p.slab, q.slab, q.top, out, "structure");
      mesh.quad(p.slab, p.lip, q.lip, q.slab, DOWN, "structure");
      mesh.quad(p.lip, p.girder, q.girder, q.lip, out, "structure");
    }
    // Between a sidewalk and the road beside it, and between all else on one bridge.
    ([1, -1] as const).forEach((s, k) => {
      const [from, to] = [gaps[i - 1][k], gaps[i][k]];
      if (!from || !to || !(from.fills || to.fills) || (from.width <= 0 && to.width <= 0)) return;
      const at = (f: Frame, gap: Gap, out: number): Vertex => {
        const [x, y] = beside(f, s * (half - rimOf(f, bridge) + (out ? Math.max(0, gap.width) + FILL_UNDER : -FILL_UNDER)), 0);
        return [x, y, gap.base, gap.offset - FILL_BELOW];
      };
      mesh.quad(at(a, from, 0), at(a, from, 1), at(b, to, 1), at(b, to, 0), [0, 0, 1], surface);
    });
  }
}

/** Whether it is a track in a road, or on the bridge of one: where the road lies under it, it has no deck of its own. */
const isInRoad = ({ carried, kind }: Bridge, { host }: Station) => familyOf(kind) === "track" && (carried || (!!host && familyOf(host.kind) === "road"));

/** The course of the style's lines on a deck, or where it would be: `bare`. */
export function deckRibbon(bridge: Bridge, looks: Ribbon["looks"], bare = false, spread?: Spread, { frames } = framesOf(bridge, spread)): Ribbon {
  const sides = sidesOf(bridge.stations).map(([x, y], i): Point => {
    const f = flareAt(bridge, bridge.stations[i].at);
    return [x * f, y * f];
  });
  const points = frames.map(({ x, y, base, deck }, i) => {
    const s = bridge.stations[i];
    return { x, y, base, offset: deck + (isInRoad(bridge, s) ? ABOVE_OTHER_DECK : ABOVE_DECK), side: sides[i], at: s.at };
  });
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

/** A point on the left (1) or right (-1) face of what carries a deck, at this height from its surface. */
type Edge = (f: Frame, sign: 1 | -1, offset: number) => Vertex;

/** Arches on piers between s = 0 and `length`: round ones, or flat ones no higher than `most`. */
function addArches(mesh: MeshBuilder, at: (s: number) => Frame, length: number, edge: Edge, bays: number, most = Infinity) {
  const bay = length / bays;
  const pier = bay * (most < Infinity ? 0.12 : 0.18);
  const radius = (bay - pier) / 2;
  const rise = Math.min(radius, most);
  const springing = -ARCH_CROWN - rise;
  /** Both side walls between two distances, down to an offset at each. */
  const walls = (s0: number, o0: number, s1: number, o1: number) => {
    const [a, b] = [at(s0), at(s1)];
    for (const sign of [1, -1] as const) {
      mesh.quad(edge(a, sign, o0), edge(b, sign, o1), edge(b, sign, -SLAB), edge(a, sign, -SLAB), [a.left[0] * sign, a.left[1] * sign, 0], "structure");
    }
  };
  for (let i = 0; i < bays; i++) {
    const from = i * bay + pier / 2;
    const curve = (k: number): [number, number] => {
      const angle = Math.PI * (1 - k / ARCH_STEPS);
      return [from + radius * (1 + Math.cos(angle)), springing + rise * Math.sin(angle)];
    };
    for (let k = 0; k < ARCH_STEPS; k++) {
      const [s0, o0] = curve(k);
      const [s1, o1] = curve(k + 1);
      walls(s0, o0, s1, o1);
      const [a, b] = [at(s0), at(s1)];
      const middle = k < ARCH_STEPS / 2 ? 1 : -1; // towards the middle of the opening
      mesh.quad(edge(a, -1, o0), edge(a, 1, o0), edge(b, 1, o1), edge(b, -1, o1), [a.dir[0] * middle * 0.1, a.dir[1] * middle * 0.1, -1], "structure");
    }
  }
  for (let i = 0; i <= bays; i++) {
    const s = i * bay;
    const [from, to] = [Math.max(0, s - pier / 2), Math.min(length, s + pier / 2)];
    walls(from, springing, to, springing);
    const f = at(s);
    if (f.base + f.deck + springing <= f.ground - FOOT) continue;
    const [a, b] = [at(from), at(to)];
    const foot = (g: Frame, sign: 1 | -1): Vertex => {
      const v = edge(g, sign, springing);
      [v[2], v[3]] = [Math.min(f.ground, f.base), -FOOT];
      return v;
    };
    for (const sign of [-1, 1] as const)
      mesh.quad(foot(a, sign), foot(b, sign), edge(b, sign, springing), edge(a, sign, springing), [a.left[0] * sign, a.left[1] * sign, 0], "structure");
    for (const [g, way] of [
      [a, -1],
      [b, 1],
    ] as const)
      mesh.quad(foot(g, -1), foot(g, 1), edge(g, 1, springing), edge(g, -1, springing), [g.dir[0] * way, g.dir[1] * way, 0], "structure");
  }
}

/** One arch from bank to bank that carries the deck on columns. */
function addWideArch(mesh: MeshBuilder, at: (s: number) => Frame, length: number, width: number, height: number, depth: number) {
  const rise = height * 0.85 - depth;
  const half = width * 0.36;
  const thick = Math.min(2.5, Math.max(0.8, length / 60));
  const topAt = (s: number) => -depth - rise * ((2 * s) / length - 1) ** 2;
  const steps = 20;
  for (let i = 0; i < steps; i++) {
    const [s0, s1] = [(length * i) / steps, (length * (i + 1)) / steps];
    const [a, b] = [at(s0), at(s1)];
    const [o0, o1] = [topAt(s0), topAt(s1)];
    const leans = Math.sign(o1 - o0) * -0.1;
    mesh.quad(beside(a, -half, o0), beside(a, half, o0), beside(b, half, o1), beside(b, -half, o1), [a.dir[0] * leans, a.dir[1] * leans, 1], "structure");
    const under = [o0 - thick, o1 - thick];
    mesh.quad(
      beside(a, -half, under[0]),
      beside(a, half, under[0]),
      beside(b, half, under[1]),
      beside(b, -half, under[1]),
      [-a.dir[0] * leans, -a.dir[1] * leans, -1],
      "structure",
    );
    for (const s of [half, -half])
      mesh.quad(beside(a, s, under[0]), beside(b, s, under[1]), beside(b, s, o1), beside(a, s, o0), [a.left[0] * s, a.left[1] * s, 0], "structure");
  }
  const columns = Math.max(4, Math.round(length / 12));
  for (let i = 0; i <= columns; i++) {
    const s = (length * i) / columns;
    if (topAt(s) < -depth - 1) block(mesh, at(s), [-0.4, 0.4], half, -depth, topAt(s) - 0.3);
  }
}

/** The ways to stand between two ends that a pier every span is not. */
type Supports = "piers" | "none" | "arches" | "wide arch" | "posts" | "bents" | "pontoons";
/** A stretch of a bridge with what it stands on, from `from` to `to`; `spans` between its piers or arches. */
interface Part {
  from: number;
  to: number;
  run: Run & { towers?: Towers };
  supports: Supports;
  height: number;
  /** Down to the piers' tops, and the thickness of the girder. */
  hold: number;
  depth: number;
  spans: number;
}

const isFlat = ({ supports, run }: Part) => supports === "arches" && (run.structure === "arch" || run.structure === "humpback");

function partsOf({ bridge, at, frames, runs }: Deck): Part[] {
  const profile: BridgeProfile = BRIDGE_PROFILES[bridge.kind];
  const heightOf = (f: Frame) => f.base + f.deck - f.ground;
  const tallest = Math.max(...frames.map(heightOf));
  return runs.flatMap((run): Part[] => {
    const { from, to, structure, towers } = run;
    const length = to - from;
    const height = structure ? Math.max(...Array.from({ length: 9 }, (_, i) => heightOf(at(from + (length * (i + 0.5)) / 9)))) : tallest;
    const girder = (from: number, to: number): Part => {
      const { min, max, perHeight } = profile.span;
      const target = Math.min(max, Math.max(min, height * perHeight));
      const spans = to - from <= profile.freeSpan ? 1 : Math.ceil((to - from) / target);
      const depth = Math.min(profile.depth ?? 3, Math.max(1.2, (to - from) / spans / 18));
      return { from, to, run, supports: "piers", height, hold: depth, depth, spans };
    };
    const on = (supports: Supports, depth: number, spans = 1): Part => ({ from, to, run, supports, height, hold: depth, depth, spans });
    if (towers) {
      const [a, b] = [Math.max(from, towers.zone[0]), Math.min(to, towers.zone[1])];
      const depth = profile.depth ?? Math.min(3, Math.max(1.2, (b - a) / 200));
      const parts: Part[] = [];
      if (a - from > SHORT_PART) parts.push(girder(from, a));
      if (b > a) parts.push({ ...on("none", depth), from: a - from > SHORT_PART ? a : from, to: to - b > SHORT_PART ? b : to });
      if (to - b > SHORT_PART) parts.push(girder(Math.max(from, b), to));
      return parts.length ? parts : [girder(from, to)];
    }
    switch (structure) {
      case "viaduct": {
        const arched = profile.construction === "viaduct" && !bridge.assumed && height >= ARCH_MIN_HEIGHT && length >= ARCH_MIN_LENGTH;
        return arched ? [on("arches", ARCH_CROWN, Math.max(2, Math.round(length / Math.min(22, Math.max(12, height * 0.7)))))] : [girder(from, to)];
      }
      case "arch":
      case "humpback": {
        if (height < ARCH_CROWN + 1) return [on("none", Math.min(ARCH_CROWN, 1))];
        if (familyOf(bridge.kind) !== "track" && height >= WIDE_ARCH_FROM && length >= ARCH_MIN_LENGTH && length < height * WIDE_ARCH)
          return [on("wide arch", 1.2)];
        const { perHeight, min, max } = FLAT_ARCH;
        return [on("arches", ARCH_CROWN, Math.max(1, Math.round(length / Math.min(max, Math.max(min, height * perHeight)))))];
      }
      case "truss": {
        const part = { ...girder(from, to), spans: Math.ceil(length / Math.min(TRUSS_SPAN.max, Math.max(TRUSS_SPAN.min, length / 3))) };
        const tall = isDeckTruss(bridge, height) ? trussHeight(bridge, length / part.spans) : 0;
        return [{ ...part, depth: 1, hold: tall ? SLAB + tall : 1 }];
      }
      case "boardwalk":
        return [on("posts", 0.3, Math.max(1, Math.round(length / POSTS_EVERY)))];
      case "trestle":
        return [on("bents", 1, Math.max(1, Math.round(length / BENTS_EVERY)))];
      case "floating":
        return [on("pontoons", 0.8, Math.max(1, Math.round(length / PONTOONS_EVERY)))];
      case "simple-suspension":
        return [on("none", 0.3)];
      default:
        return [girder(from, to)];
    }
  });
}
/** Many alike in a row: thin posts under a boardwalk, bents of a trestle, pontoons with their columns. */
function addRow(mesh: MeshBuilder, at: (s: number) => Frame, length: number, half: number, hold: number, supports: Supports, n: number) {
  for (let i = 0; i <= n; i++) {
    // A pontoon lies under the middle of its span.
    if (supports === "pontoons" && i === n) break;
    const f = at((length * (supports === "pontoons" ? i + 0.5 : i)) / n);
    const clear = f.base + f.deck - hold - f.ground;
    if (supports === "pontoons") {
      const reach = (length / n) * 0.42;
      const top = Math.max(-hold - clear + PONTOON, -hold - clear);
      block(mesh, f, [-reach, reach], half * 1.1, Math.min(-hold, top));
      if (clear > PONTOON + 0.3) for (const u of [-reach * 0.7, reach * 0.7]) block(mesh, f, [u - 0.4, u + 0.4], half * 0.7, -hold, top);
      continue;
    }
    if (clear < 0.2) continue;
    const thick = supports === "posts" ? 0.09 : 0.25;
    for (const side of supports === "posts" ? [-1, 1] : [-1, -0.35, 0.35, 1])
      leg(mesh, f, side * half * 0.85, side * (half * 0.85 + (supports === "bents" ? clear * 0.12 : 0)), -hold, thick);
    if (supports === "bents")
      for (let down = 0; down < clear - 1; down += 5) block(mesh, f, [-0.3, 0.3], half * 0.9 + down * 0.12, -hold - down, -hold - down - 0.45);
  }
}

/** A post into the ground that may lean outwards. */
function leg(mesh: MeshBuilder, f: Frame, side: number, foot: number, top: number, thick: number) {
  const [p, q] = [beside(f, foot, 0), beside(f, side, top)];
  bar(
    mesh,
    [p[0], p[1], Math.min(f.ground, f.base), -1, p[4], p[5], p[6]],
    q,
    [f.dir[0] * thick, f.dir[1] * thick, 0],
    [-f.dir[1] * thick, f.dir[0] * thick, 0],
    "structure",
  );
}

/** The ropes and hangers beside a hanging footway, instead of a parapet. */
function addRopes(mesh: MeshBuilder, { half, at }: Deck, { from, to }: Run) {
  const n = Math.max(2, Math.round((to - from) / 2.5));
  const stations = Array.from({ length: n + 1 }, (_, i) => at(from + ((to - from) * i) / n));
  // Higher at the ends, where the ropes come down from their posts.
  const rail = (i: number) => 1.1 + 1.2 * ((2 * i) / n - 1) ** 4;
  stations.forEach((f, i) => {
    for (const side of [half, -half]) {
      const end = i === 0 || i === n;
      const w = end ? 0.12 : 0.025;
      const across: Vec = [-f.dir[1] * w, f.dir[0] * w, 0];
      bar(
        mesh,
        beside(f, side, end ? -2 : 0),
        beside(f, side, rail(i) + (end ? 0.2 : 0)),
        [f.dir[0] * w, f.dir[1] * w, 0],
        across,
        end ? "structure" : "steel",
      );
      if (i) bar(mesh, beside(stations[i - 1], side, rail(i - 1)), beside(f, side, rail(i)), [0, 0, 0.045], [-f.dir[1] * 0.045, f.dir[0] * 0.045, 0], "steel");
    }
  });
}
/** Between two decks in one outline is a deck up to this gap (m). */
const WIDEST_GAP = 16;
/** Wide enough to find every deck across such a gap. */
const OUTLINE_CELL = 40;
/** Another deck goes on where it covers what is this far (m) beyond the edge. */
const BEYOND_EDGE = 0.6;
/** A path's deck lies on the ground up to this height (m): no parapet across a road there. */
const ON_GROUND = 1;
/** What is left beside the cables is no stretch of its own up to this length (m). */
const SHORT_PART = 10;

type Spot = Pick<Frame, "x" | "y">;
/** A stretch between two stations, as others see it. */
interface Segment {
  owner: Bridge;
  half: number;
  a: Frame;
  b: Frame;
  station: Station;
  outlines: Station["outlines"];
  family: Family;
}
/** Who carries a way at this distance along it, if that is another one. */
const hostAt = ({ stations }: Bridge, at: number) => stations.find((s) => s.at >= at - 0.01)?.host;
/** The outlines a station lies in. Those drawn a little short of the abutment count for the next station too. */
const outlinesOf = ({ stations, approach, length }: Bridge, i: number) => {
  const { outlines, at } = stations[i];
  if (outlines?.length || at < approach[0] - 0.01 || at > length - approach[1] + 0.01) return outlines;
  return [stations[i - 1], stations[i + 1]].find((s) => s?.outlines?.length)?.outlines ?? outlines;
};
/** The same place this far to the left of the axis, for what does not get wider with the deck. */
const aside = (f: Frame, side: number): Frame => ({ ...f, x: f.x - f.dir[1] * side, y: f.y + f.dir[0] * side, spread: undefined });

/** One vertex list for all bridges, see VERTEX_FLOATS; triangles. Piers keep off the `roads` on the ground where they can. */
export function buildMesh(...input: Parameters<typeof meshSteps>): Float32Array {
  return finish(meshSteps(...input));
}

/** {@link buildMesh} in steps. */
export function* meshSteps(
  bridges: Bridge[],
  roads: Road[] = [],
  spreadOf: SpreadOf = () => undefined,
  towersOf = placeTowers(bridges),
  isWater: (p: Point) => boolean = () => false,
  /** The course of a bridge, if it is known already. */
  courseOf: (bridge: Bridge) => Course | undefined = () => undefined,
): Steps<Float32Array> {
  const mesh = new Builder(BRIDGE_PARTS);
  const all = bridges.map((bridge): Deck => {
    const spread = spreadOf(bridge);
    const half = spread ? spread.half + BRIDGE_PROFILES[bridge.kind].parapet.width : bridge.width / 2;
    const runs = runsOf(bridge).map((run) => ({ ...run, towers: towersOf(bridge, run) }));
    return { bridge, half, runs, ...(courseOf(bridge) ?? framesOf(bridge, spread)) };
  });

  // Tracks and carriageways side by side, ramps joining: no parapet where another deck goes on.
  const cell = 24;
  const grid = new Grid<Segment>(cell);
  /** What can be on one bridge with a way in an outline, which may be wide: those in outlines, and roads and sidewalks also without. */
  const outlined = new Grid<Segment>(OUTLINE_CELL);
  /** What has a host. */
  const guests = new Grid<Segment>(HOST_CELL);
  const hosts = new Set<Bridge>();
  const isGuest = new Set<Bridge>();
  const put = ({ bridge, half, frames }: Deck, i: number) => {
    const [a, b] = [frames[i - 1], frames[i]];
    const segment = { owner: bridge, half, a, b, station: bridge.stations[i], outlines: outlinesOf(bridge, i), family: familyOf(bridge.kind) };
    const middle = [(a.x + b.x) / 2, (a.y + b.y) / 2] as const;
    grid.add(...middle, segment);
    if (segment.outlines?.length || segment.family !== "track") outlined.add(...middle, segment);
    if (!segment.station.host) return;
    guests.add(...middle, segment);
    hosts.add(segment.station.host);
    isGuest.add(bridge);
  };
  const inRoad: { deck: Deck; i: number }[] = [];
  for (const deck of all) deck.frames.forEach((_, i) => i && (isInRoad(deck.bridge, deck.bridge.stations[i]) ? inRoad.push({ deck, i }) : put(deck, i)));
  /** Whether a track in a road has the road's deck under it. */
  const isOnRoad = (bridge: Bridge, f: Frame, i: number) =>
    isInRoad(bridge, bridge.stations[i]) &&
    grid
      .near(f.x, f.y)
      .some(
        ({ owner, half, a, b, station }) =>
          familyOf(owner.kind) === "road" &&
          levelOf(station.layer) === levelOf(bridge.stations[i].layer) &&
          (closestWithin(f, a, b, half)?.d ?? Infinity) < half - RAIL_M,
      );
  const onRoad = new Map(all.map(({ bridge, frames }) => [bridge, frames.map((f, i) => isOnRoad(bridge, f, i))]));
  // Beside the road such a track has a deck.
  for (const { deck, i } of inRoad) if (!onRoad.get(deck.bridge)![i - 1] || !onRoad.get(deck.bridge)![i]) put(deck, i);
  const isEdge = (bridge: Bridge, f: Frame, side: number) => {
    const at = (side: number) => ({ x: f.x + f.left[0] * side, y: f.y + f.left[1] * side });
    const p = at(side);
    const beyond = at(side + Math.sign(side) * BEYOND_EDGE);
    for (const { owner, half, a, b } of grid.near(p.x, p.y)) {
      if (owner === bridge) continue;
      const hit = closestWithin(p, a, b, half + 0.3);
      if (!hit || hit.d >= half + 0.3 || Math.abs(a.base + a.deck + (b.base + b.deck - a.base - a.deck) * hit.t - f.base - f.deck) >= 1.5) continue;
      // One that only reaches the edge, a branch that begins on this deck or the end of a way, does not go on there.
      if ((closestWithin(beyond, a, b, half + 0.3)?.d ?? Infinity) < half + 0.3) return false;
    }
    return true;
  };

  const places = new Map(all.map(({ bridge }, i) => [bridge, i]));
  /** What is beside it to the left and right on the same bridge: the road to a sidewalk, the tracks to a road. One bridge in reality, whatever is drawn between them. */
  const gapsOf = (bridge: Bridge, f: Frame, i: number, half: number): Gaps => {
    const station = bridge.stations[i];
    const outlines = outlinesOf(bridge, i);
    const family = familyOf(bridge.kind);
    const gaps: Gaps = [undefined, undefined];
    for (const { owner, half: other, a, b, station: its, outlines: theirOutlines, family: theirs } of (outlines?.length ? outlined : grid).near(f.x, f.y)) {
      if (owner === bridge) continue;
      const isWalk = family !== theirs && family !== "track" && theirs !== "track";
      const isLevel = levelOf(its.layer) === levelOf(station.layer);
      if (!isWalk && (!outlines?.length || !isLevel)) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const l2 = dx * dx + dy * dy;
      const along = dx * f.dir[0] + dy * f.dir[1];
      if (along * along < ALONG * ALONG * l2) continue;
      const t = l2 ? Math.max(0, Math.min(1, ((f.x - a.x) * dx + (f.y - a.y) * dy) / l2)) : 0;
      const x = a.x + dx * t - f.x;
      const y = a.y + dy * t - f.y;
      const d = Math.hypot(x, y);
      // The same line going on is not beside it.
      if (d < SAME_LINE) continue;
      const side = x * f.left[0] + y * f.left[1];
      if (Math.abs(side) < ALONG * d) continue;
      const k = side > 0 ? 0 : 1;
      const width = d - half + rimOf(f, bridge) - other + rimOf(a, owner);
      // How far one looks depends on the grid: those farther apart are never one deck, wherever the map's centre is.
      if (width > WIDEST_GAP || (gaps[k] && gaps[k].width <= width)) continue;
      const base = a.base + (b.base - a.base) * t;
      const offset = a.deck + (b.deck - a.deck) * t;
      const fills = (family === "path") === (theirs === "path") ? places.get(bridge)! < places.get(owner)! : family === "path";
      const isOne = (isWalk && d <= (bridge.width + owner.width) / 2 + BESIDE_DECK_M) || (isLevel && sharesOutline({ outlines: theirOutlines }, { outlines }));
      const isBeside = isOne && Math.abs(base + offset - f.base - f.deck) <= 1.5;
      if (!isBeside && !isLevel) continue;
      gaps[k] = { width, base, offset, fills, isBeside };
    }
    // One of another bridge or at another height is not beside it, but nothing goes over that to the next one either.
    return gaps.map((gap) => (gap?.isBeside ? gap : undefined)) as Gaps;
  };

  /** How far all that a bridge carries reaches to the left and to the right of its axis, and the lowest ground there; none if it is alone. */
  const loadOf = (bridge: Bridge, f: Frame, half: number) => {
    let load: { left: number; right: number; ground: number } | undefined;
    for (const { owner, half: other, a, b, station } of guests.near(f.x, f.y)) {
      if (station.host !== bridge || owner === bridge) continue;
      const { t, d } = closestWithin(f, a, b, Infinity)!;
      const [x, y] = [a.x + (b.x - a.x) * t - f.x, a.y + (b.y - a.y) * t - f.y];
      // Not one that ends before it gets here, nor one that is higher or lower.
      if (Math.abs(x * f.dir[0] + y * f.dir[1]) > 0.3 * d + 1 || Math.abs(a.base + a.deck - f.base - f.deck) > 2) continue;
      const side = y * f.dir[0] - x * f.dir[1];
      load ??= { left: half, right: -half, ground: f.ground };
      load = { left: Math.max(load.left, side + other), right: Math.min(load.right, side - other), ground: Math.min(load.ground, a.ground) };
    }
    return load;
  };

  const roadCell = 24;
  const roadGrid = new Grid<{ a: Spot; b: Spot; width: number }>(roadCell);
  if (bridges.length)
    for (const { points, width } of roads)
      for (let i = 1; i < points.length; i++) {
        const [p, q] = [points[i - 1], points[i]];
        const n = Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 16);
        const on = (k: number): Spot => ({ x: p[0] + ((q[0] - p[0]) * k) / n, y: p[1] + ((q[1] - p[1]) * k) / n });
        for (let k = 0, a = on(0); k < n; k++) {
          const [middle, b] = [on(k + 0.5), on(k + 1)];
          roadGrid.add(middle.x, middle.y, { a, b, width });
          a = b;
        }
      }
  /** Whether the edge of a deck lies in the middle of a road on the ground. */
  const isInRoadway = (f: Frame, side: number) => {
    const p = { x: f.x + f.left[0] * side, y: f.y + f.left[1] * side };
    return roadGrid.near(p.x, p.y).some(({ a, b, width }) => (closestWithin(p, a, b, width / 2)?.d ?? Infinity) < width / 2 - 0.5);
  };
  /** Whether a pier at `f` would stand on a road or go through a deck below. */
  const blocked = (bridge: Bridge, f: Frame, halfWidth: number, thick: number, underside: number) =>
    [-halfWidth, 0, halfWidth].some((side) => {
      const p = { x: f.x - f.dir[1] * side, y: f.y + f.dir[0] * side };
      const within = (a: Spot, b: Spot, width: number) => {
        const most = width / 2 + thick + PIER_GAP;
        const hit = closestWithin(p, a, b, most);
        return !!hit && hit.d < most;
      };
      for (const { a, b, width } of roadGrid.near(p.x, p.y)) if (within(a, b, width)) return true;
      for (const { owner, half, a, b } of grid.near(p.x, p.y)) if (owner !== bridge && a.base + a.deck < underside && within(a, b, half * 2)) return true;
      return false;
    });

  const partsAlong = new Map(all.map((deck) => [deck, partsOf(deck)]));
  /** Whether what a main way stands on is made for all on its bridge: arches and posts are its own, but the flat ones. */
  const own = new Set(
    all
      .filter((deck) => hosts.has(deck.bridge) && partsAlong.get(deck)!.some((p) => p.supports !== "piers" && p.supports !== "none" && !isFlat(p)))
      .map(({ bridge }) => bridge),
  );
  const carriesAll = (host: Bridge) => !own.has(host);
  const junctions = new Grid<Point>(3);
  const piers = new Grid<{ point: Point }>(PIER_ROW);
  const stand = ({ bridge, half, at }: Deck, part: Part, abutment: [boolean, boolean], girder: number) => {
    const { from, supports, height, spans } = part;
    const profile: BridgeProfile = BRIDGE_PROFILES[bridge.kind];
    const { max } = profile.span;
    const length = part.to - from;
    const hold = Math.max(part.hold, girder);
    const on = (s: number) => at(from + s);
    if (supports === "none") return;
    if (supports === "arches") {
      // The flat ones are built once for all decks side by side.
      if (!isFlat(part)) addArches(mesh, on, length, (f, sign, offset) => beside(f, sign * (half - 0.3), offset), spans);
      return;
    }
    if (supports === "wide arch") return addWideArch(mesh, on, length, half * 2, height, hold);
    if (supports !== "piers") return addRow(mesh, on, length, half, hold, supports, spans);
    if (profile.hangsFrom !== undefined && height > profile.hangsFrom) return;
    let standing = 0; // where the last pier stands
    for (let i = 0; i <= spans; i++) {
      const end = i === 0 ? 0 : i === spans ? 1 : undefined;
      if (end !== undefined && abutment[end]) continue;
      let place = (length * i) / spans;
      let f = on(place);
      const placed = piers.near(f.x, f.y);
      // A junction is the end of several bridges, its pier stands once.
      if (end !== undefined) {
        const { x, y } = f;
        // Stairs over a canal span it: no pier in the water where a flight meets the deck.
        if (familyOf(bridge.kind) === "path" && length <= profile.freeSpan && isWater([x, y])) continue;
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
      // The main way's piers carry all on its bridge.
      const host = isGuest.has(bridge) && hostAt(bridge, from + place);
      if (host && carriesAll(host)) {
        standing = place;
        continue;
      }
      const load = hosts.has(bridge) ? loadOf(bridge, f, half) : undefined;
      const clear = f.base + f.deck - hold - f.ground;
      if (clear < PIER_MIN_HEIGHT) continue;
      const thick = Math.min(3, Math.max(1.2, clear / 14)) / 2;
      const width = load ? load.left - load.right : half * 2;
      const n = load ? Math.max(1, Math.round(width / SHAFT_EVERY)) : 1;
      const shaft = (width / n) * 0.2;
      /** The shafts under all that it carries, side by side. */
      const shaftsAt = (g: Frame) =>
        load ? Array.from({ length: n }, (_, k) => aside({ ...g, ground: Math.min(g.ground, load.ground) }, load.right + (width * (k + 0.5)) / n)) : [g];
      const isClear = (g: Frame) => !blocked(bridge, g, shaft * 1.15, thick, g.base + g.deck - hold - 1);
      const isFree = (g: Frame) => shaftsAt(g).every(isClear);
      let shafts = shaftsAt(f);
      if (!isFree(f)) {
        // The nearest free place along the bridge. None: do without the pier if the span allows, else let it stand.
        let free: number | undefined;
        for (let d = PIER_STEP; d <= reach && free === undefined; d += PIER_STEP)
          free = [place + d, place - d].find((p) => p >= 0 && p <= length && isFree(on(p)));
        if (free === undefined && (length * Math.min(spans, i + 1)) / spans - standing <= max) continue;
        if (free !== undefined) f = on((place = free));
        shafts = shaftsAt(f);
        // One of several may be missing under the beam they carry.
        const clear = free === undefined && n > 1 ? shafts.filter(isClear) : [];
        if (clear.length >= n / 2) shafts = clear;
      }
      standing = place;
      piers.add(f.x, f.y, { point: [f.x, f.y] });
      const cap = Math.min(1.5, clear / 3);
      if (load && n > 1) block(mesh, aside(f, (load.left + load.right) / 2), [-thick, thick], width / 2 - Math.min(half, width / 4) * 0.4, -hold, -hold - cap);
      else block(mesh, shafts[0], [-thick, thick], (width / 2) * 0.6, -hold, -hold - cap, shaft);
      for (const g of shafts) block(mesh, g, [-thick, thick], shaft, -hold - cap, undefined, shaft * 1.15);
    }
  };

  for (const deck of all) {
    yield;
    const { bridge, half, frames, at } = deck;
    const parts = partsAlong.get(deck)!;
    // Piers and arches carry the bridge itself, not its approaches.
    const [before, after] = bridge.approach;
    const length = bridge.length - before - after;
    const thin = parts.every(({ run }) => THIN.includes(run.structure));
    const depth = Math.max(...parts.map((p) => p.depth));

    const isPath = familyOf(bridge.kind) === "path";
    const gaps = frames.map((f, i): Gaps => (onRoad.get(bridge)![i] ? [undefined, undefined] : gapsOf(bridge, f, i, half)));
    addDeck(
      mesh,
      bridge,
      frames,
      half,
      depth,
      frames.map((f, i) => {
        const { at: s, structure } = bridge.stations[i];
        const low = (s < before || s > bridge.length - after) && f.base + f.deck - f.ground < PARAPET_FROM;
        if (low || THIN.includes(structure)) return [false, false];
        const isOpen = (side: number) => isPath && f.base + f.deck - f.ground < ON_GROUND && isInRoadway(f, side);
        return [!gaps[i][0] && isEdge(bridge, f, half) && !isOpen(half), !gaps[i][1] && isEdge(bridge, f, -half) && !isOpen(-half)];
      }),
      onRoad.get(bridge)!,
      gaps,
      thin ? THIN_SLAB : SLAB,
    );

    if (bridge.carried) continue;
    parts.forEach((part, p) => stand(deck, part, [p === 0 && bridge.abutment[0], p === parts.length - 1 && bridge.abutment[1]], depth));
    for (const { run } of parts) if (run.structure === "simple-suspension") addRopes(mesh, deck, run);
    // Abutments: the deck's ends stand on a wall into the ground.
    const deep = Math.min(3, length / 3);
    if (bridge.abutment[0]) addAbutment(mesh, frames, bridge, at, [0, before + deep], half - 0.1);
    if (bridge.abutment[1]) addAbutment(mesh, frames, bridge, at, [bridge.length - after - deep, bridge.length], half - 0.1);
  }
  const partOf = (deck: Deck, run: Run) => partsAlong.get(deck)!.find((p) => p.run === run)!;
  addShared(mesh, all, {
    isArched: (deck, run) => isFlat(partOf(deck, run)),
    spanOf: (deck, run) => (run.to - run.from) / partOf(deck, run).spans,
    addArches: ({ deck, from, to, edges }, run) => {
      const { spans, height } = partOf(deck, run);
      const edge: Edge = (f, sign, offset) => onEdge(f, edges[sign > 0 ? 0 : 1], sign, offset, -0.3);
      addArches(mesh, (s) => deck.at(from + s), to - from, edge, spans, Math.max(1, height - ARCH_CROWN - 0.4));
    },
  });
  return mesh.result();
}
