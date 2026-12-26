import { bar, MeshBuilder, type Vec, type Vertex } from "../mesh";
import type { Lift, Support } from "./lifts";
import { LIFT_PROFILES, type Carrier, type LiftPart, type LiftProfile } from "./types";

/** The parts in the order of their index in the vertices. */
export const LIFT_PARTS: readonly LiftPart[] = ["pylon", "rope", "cabin", "window", "chair"];

/** Pylons reach this far into the ground, for slopes and for coarser terrain farther away. */
const FOOT = 3;
/** Half the thickness of a rope: far more than a real one has, or it would not show. */
const ROPE = 0.09;
/** A rope between two pylons is drawn in pieces of about this length. */
const ROPE_STEP = 30;
/** How far (m) carriers hang below the rope. */
const HANG = 2;

/** A straight stretch between two supports. */
interface Stretch {
  a: Support;
  b: Support;
  length: number;
  dir: [number, number];
}

/**
 * One vertex list for all lifts, see VERTEX_FLOATS; triangles. Ropes are drawn `grow` times as thick as built, pylons and
 * what hangs on the ropes grow half as much, so that a lift can be made out from far away.
 */
export function buildLiftMesh(lifts: Lift[], grow = 1): Float32Array {
  const larger = (1 + Math.min(grow, 5)) / 2;
  const mesh = new MeshBuilder(LIFT_PARTS);
  for (const { kind, supports, length } of lifts) {
    const profile: LiftProfile = LIFT_PROFILES[kind];
    const half = profile.gauge / 2;
    const stretches = supports.slice(1).map((b, i): Stretch => {
      const a = supports[i];
      const l = b.at - a.at || 1;
      return { a, b, length: l, dir: [(b.x - a.x) / l, (b.y - a.y) / l] };
    });
    const sides = half ? [half, -half] : [0];

    supports.forEach((s, i) => {
      const [p, q] = [stretches[Math.max(0, i - 1)].dir, stretches[Math.min(stretches.length - 1, i)].dir];
      const l = Math.hypot(p[0] + q[0], p[1] + q[1]) || 1;
      addSupport(mesh, s, [(p[0] + q[0]) / l, (p[1] + q[1]) / l], { ...profile, pylon: profile.pylon * larger }, profile.pylon > 2);
    });

    /** The rope at a share of a stretch: the ground's part of its height goes straight from pylon to pylon. */
    const on = ({ a, b, length, dir }: Stretch, t: number, side: number, below = 0): Vertex => [
      a.x + (b.x - a.x) * t - dir[1] * side,
      a.y + (b.y - a.y) * t + dir[0] * side,
      a.ground + (b.ground - a.ground) * t,
      a.height + (b.height - a.height) * t - 4 * profile.sag * length * t * (1 - t) - below,
    ];
    for (const stretch of stretches) {
      const n = Math.max(2, Math.min(24, Math.round(stretch.length / ROPE_STEP)));
      const thick = kind === "cable_car" ? ROPE * 1.6 * grow : ROPE * grow;
      const across: Vec = [-stretch.dir[1] * thick, stretch.dir[0] * thick, 0];
      for (const side of sides) for (let k = 0; k < n; k++) bar(mesh, on(stretch, k / n, side), on(stretch, (k + 1) / n, side), across, [0, 0, thick], "rope");
    }

    // Up on one side, down on the other, half a distance apart. Two cabins only: they pass each other near the middle.
    const { every, carriers } = profile;
    sides.forEach((side, k) => {
      const places = every ? Array.from({ length: Math.floor(length / every) }, (_, i) => (i + (k ? 0.75 : 0.25)) * every) : [length * (k ? 0.62 : 0.38)];
      places.forEach((at, i) => {
        const stretch = stretches.find(({ b }) => b.at >= at);
        if (!stretch) return;
        const t = (at - stretch.a.at) / stretch.length;
        const ends = Math.min(at, length - at);
        if (ends < 6) return;
        addCarrier(mesh, carriers[i % carriers.length], (below) => on(stretch, t, side, below), stretch.dir, profile, larger);
      });
    });
  }
  return mesh.result();
}

/** A pylon with its arms, or the frame that holds the ropes in a station. */
function addSupport(mesh: MeshBuilder<LiftPart>, s: Support, dir: [number, number], { gauge, pylon }: LiftProfile, tower: boolean) {
  const half = gauge / 2;
  const across = (d: number): Vec => [-dir[1] * d, dir[0] * d, 0];
  const along = (d: number): Vec => [dir[0] * d, dir[1] * d, 0];
  const at = (side: number, offset: number): Vertex => [s.x - dir[1] * side, s.y + dir[0] * side, s.ground, offset];
  const top = s.height - 0.2;
  const thick = pylon / 2;
  if (tower && !s.station) {
    // Four legs that come together, with two rings: a lattice tower.
    const levels = [-FOOT, s.height * 0.4, s.height * 0.75, top];
    const width = (offset: number) => pylon * (1.1 - (0.7 * Math.max(0, offset)) / s.height);
    const corner = (u: number, v: number, offset: number): Vertex => {
      const [x, y] = [s.x + (dir[0] * u - dir[1] * v) * width(offset), s.y + (dir[1] * u + dir[0] * v) * width(offset)];
      return [x, y, s.ground, offset];
    };
    const corners = [
      [1, 1],
      [1, -1],
      [-1, -1],
      [-1, 1],
    ];
    corners.forEach(([u, v], i) => {
      bar(mesh, corner(u, v, -FOOT), corner(u, v, top), along(0.35), across(0.35), "pylon");
      const [w, z] = corners[(i + 1) % 4];
      levels.slice(1).forEach((level, k) => {
        bar(mesh, corner(u, v, level), corner(w, z, level), i % 2 ? across(0.2) : along(0.2), [0, 0, 0.2], "pylon");
        bar(mesh, corner(u, v, Math.max(0, levels[k])), corner(w, z, level), i % 2 ? across(0.15) : along(0.15), [0, 0, 0.15], "pylon");
      });
    });
  } else bar(mesh, at(0, -FOOT), at(0, top), across(thick), along(thick), "pylon");
  if (!half) return;
  bar(mesh, at(-half - 0.4, top), at(half + 0.4, top), along(Math.max(0.2, thick * 0.6)), [0, 0, Math.max(0.2, thick * 0.5)], "pylon");
  // The sheaves the ropes run over.
  if (!s.station)
    for (const side of [half, -half])
      bar(mesh, [...along2(at(side, top), dir, -1.2)], [...along2(at(side, top), dir, 1.2)], across(0.15), [0, 0, 0.2], "pylon");
}

const along2 = ([x, y, base, offset]: Vertex, dir: [number, number], d: number): Vertex => [x + dir[0] * d, y + dir[1] * d, base, offset];

function addCarrier(
  mesh: MeshBuilder<LiftPart>,
  carrier: Carrier,
  at: (below: number) => Vertex,
  dir: [number, number],
  { cabin }: LiftProfile,
  larger: number,
) {
  const across = (d: number): Vec => [-dir[1] * d * larger, dir[0] * d * larger, 0];
  const along = (d: number): Vec => [dir[0] * d * larger, dir[1] * d * larger, 0];
  /** A closed box below the rope. */
  const box = (from: number, to: number, long: number, wide: number, part: LiftPart, shift = 0) => {
    const [a, b] = [along2(at(from), dir, shift), along2(at(to), dir, shift)];
    bar(mesh, a, b, along(long / 2), across(wide / 2), part);
    for (const [p, up] of [
      [a, 1],
      [b, -1],
    ] as const) {
      const corner = (u: number, v: number): Vertex => [
        p[0] + ((dir[0] * u * long - dir[1] * v * wide) * larger) / 2,
        p[1] + ((dir[1] * u * long + dir[0] * v * wide) * larger) / 2,
        p[2],
        p[3],
      ];
      mesh.quad(corner(1, 1), corner(1, -1), corner(-1, -1), corner(-1, 1), [0, 0, up], part);
    }
  };
  if ((carrier === "cabin" || carrier === "crate") && cabin) {
    const [long, wide, high] = cabin;
    const hang = carrier === "crate" ? 0.8 : HANG;
    bar(mesh, at(0), at(hang), across(0.12), along(0.12), "chair");
    if (carrier === "crate") return box(hang, hang + high, long, wide, "cabin");
    // A band of windows all around, below the roof.
    box(hang, hang + high * 0.18, long, wide, "cabin");
    box(hang + high * 0.18, hang + high * 0.55, long, wide, "window");
    box(hang + high * 0.55, hang + high, long, wide, "cabin");
  } else if (carrier === "chair") {
    bar(mesh, at(0), at(HANG), across(0.08), along(0.08), "chair");
    box(HANG, HANG + 0.9, 0.15, 2.2, "chair", -0.3);
    box(HANG + 0.75, HANG + 0.95, 0.7, 2.2, "chair", 0.1);
  } else {
    bar(mesh, at(0), at(HANG * 1.6), across(0.06), along(0.06), "chair");
    bar(mesh, along2(at(HANG * 1.6), [-dir[1], dir[0]], -0.7), along2(at(HANG * 1.6), [-dir[1], dir[0]], 0.7), along(0.08), [0, 0, 0.08], "chair");
  }
}
