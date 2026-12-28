import { bar, finish, MeshBuilder as Builder, type Steps, type Vec, type Vertex } from "../mesh";
import { beside, block, BRIDGE_PARTS, FOOT, framesOf, SLAB, type Frame, type MeshBuilder, type Spread, type SpreadOf } from "./frames";
import { BESIDE_DECK_M, closest, familyOf, Grid, type Bridge } from "./network";
import { sidesOf, type Ribbon } from "../styleLines";
import { placeTowers, runsOf, type Run, type Towers } from "./structures";
import { addShared, onEdge, isDeckTruss, trussHeight, type Deck } from "./superstructure";
import { BRIDGE_PROFILES, type BridgePart, type BridgeProfile, type BridgeStructure, type Point, type Road } from "./types";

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
/** Steps (m) in which a pier moves along its bridge to find a free place. */
const PIER_STEP = 2;
/** Below this height above the ground a pier would not show. */
const PIER_MIN_HEIGHT = 2;

/** Distances from the bridge's axis (left positive) and offsets from the deck, joined by a face from station to station. */
type Strip = [from: [side: number, offset: number], to: [side: number, offset: number], out: [side: number, up: number], part: BridgePart];

/** From the edge of a deck to that of the road or sidewalk beside it, and the height of that one. */
interface Gap {
  width: number;
  base: number;
  offset: number;
}

/** Deck, girder, parapets and rails: a cross-section drawn along the bridge. */
function addDeck(
  mesh: MeshBuilder,
  bridge: Bridge,
  frames: Frame[],
  half: number,
  depth: number,
  parapets: [left: boolean, right: boolean][],
  onRoad: boolean[],
  gaps: [left: Gap | undefined, right: Gap | undefined][],
  slab: number,
) {
  const profile: BridgeProfile = BRIDGE_PROFILES[bridge.kind];
  const { height, width } = profile.parapet;
  const surface = (bridge.ramp && profile.ramp?.surface) || profile.surface;
  const web = half * 0.6;
  const lip = Math.min(0.2, depth - slab);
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
      strips.push([[s * edge, top], [s * edge, -slab], [s, 0], "structure"]);
      strips.push([[s * edge, -slab], [s * web, -slab - lip], [0, -1], "structure"]);
      strips.push([[s * web, -slab - lip], [s * web, -depth], [s, 0], "structure"]);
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
      case undefined:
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
/** What is left beside the cables is no stretch of its own up to this length (m). */
const SHORT_PART = 10;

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
): Steps<Float32Array> {
  const mesh = new Builder(BRIDGE_PARTS);
  const all = bridges.map((bridge): Deck => {
    const spread = spreadOf(bridge);
    const half = spread ? spread.half + BRIDGE_PROFILES[bridge.kind].parapet.width : bridge.width / 2;
    const runs = runsOf(bridge).map((run) => ({ ...run, towers: towersOf(bridge, run) }));
    return { bridge, half, runs, ...framesOf(bridge, spread) };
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
      const clear = f.base + f.deck - hold - f.ground;
      if (clear < PIER_MIN_HEIGHT) continue;
      const thick = Math.min(3, Math.max(1.2, clear / 14)) / 2;
      const shaft = half * 0.4;
      const isFree = (g: Frame) => !blocked(bridge, g, shaft * 1.15, thick, g.base + g.deck - hold - 1);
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
      block(mesh, f, [-thick, thick], half * 0.6, -hold, -hold - cap, shaft);
      block(mesh, f, [-thick, thick], shaft, -hold - cap, undefined, shaft * 1.15);
    }
  };

  const partsAlong = new Map(all.map((deck) => [deck, partsOf(deck)]));
  for (const deck of all) {
    yield;
    const { bridge, half, frames, at } = deck;
    const parts = partsAlong.get(deck)!;
    // Piers and arches carry the bridge itself, not its approaches.
    const [before, after] = bridge.approach;
    const length = bridge.length - before - after;
    const thin = parts.every(({ run }) => THIN.includes(run.structure));
    const depth = Math.max(...parts.map((p) => p.depth));

    const gaps = frames.map((f): [Gap | undefined, Gap | undefined] => [gapTo(bridge, f, half, 1), gapTo(bridge, f, half, -1)]);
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
        return [!gaps[i][0] && isEdge(bridge, f, half), !gaps[i][1] && isEdge(bridge, f, -half)];
      }),
      frames.map((f) => isOnRoad(bridge, f)),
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
