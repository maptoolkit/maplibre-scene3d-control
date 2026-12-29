import { describe, expect, it } from "vitest";
import type { Point } from "../src/bridges/types";
import { buildLifts, type Lift } from "../src/lifts/lifts";
import { buildLiftMesh, LIFT_PARTS } from "../src/lifts/mesh";
import { LIFT_PROFILES, type LiftKind, type LiftPiece } from "../src/lifts/types";
import { VERTEX_FLOATS } from "../src/mesh";

const piece = (from: number, to: number, extra: Partial<LiftPiece> = {}): LiftPiece => ({
  points: [
    [from, 0],
    [to, 0],
  ],
  kind: "gondola",
  properties: {},
  tileZoom: 14,
  ...extra,
});
const slope = (x: number) => x / 3;
const places = ({ supports }: Lift) => supports.map((s) => Math.round(s.x)).sort((a, b) => a - b);
/** The least height of the ropes above the ground, away from the stations. */
const clearance = ({ kind, supports, length }: Lift, ground: (x: number) => number) => {
  let least = Infinity;
  for (let i = 1; i < supports.length; i++) {
    const [a, b] = [supports[i - 1], supports[i]];
    const l = b.at - a.at;
    for (let t = 0; t <= 1; t += 0.05) {
      const at = a.at + l * t;
      if (at < 80 || at > length - 80) continue;
      const rope = (a.ground + a.height) * (1 - t) + (b.ground + b.height) * t - 4 * LIFT_PROFILES[kind].sag * l * t * (1 - t);
      least = Math.min(least, rope - ground(a.x + (b.x - a.x) * t));
    }
  }
  return least;
};

describe("buildLifts", () => {
  it("puts pylons between the two stations, no farther apart than the kind allows", () => {
    const [lift] = buildLifts([piece(0, 1200)], slope);
    expect(lift.whole).toBe(true);
    expect(lift.supports[0].station && lift.supports[lift.supports.length - 1].station).toBe(true);
    expect(lift.supports.slice(1, -1).some((s) => s.station)).toBe(false);
    for (let i = 1; i < lift.supports.length; i++) expect(lift.supports[i].at - lift.supports[i - 1].at).toBeLessThanOrEqual(250);
    expect(clearance(lift, slope)).toBeGreaterThan(5);
  });

  it("crosses a gorge without a pylon in it and holds the ropes over a crest", () => {
    const gorge = (x: number) => (x > 400 && x < 600 ? 0 : 100);
    const [over] = buildLifts([piece(0, 1000)], gorge);
    expect(over.supports.every((s) => s.ground === 100)).toBe(true);
    const crest = (x: number) => 60 * Math.exp(-(((x - 500) / 120) ** 2));
    const [up] = buildLifts([piece(0, 1000)], crest);
    expect(clearance(up, crest)).toBeGreaterThan(4);
  });

  it("has no pylon in the water, however wide", () => {
    const isWater = ([x]: Point) => x > 200 && x < 600;
    const [lift] = buildLifts([piece(0, 1000)], () => 100, isWater);
    expect(places(lift).filter((x) => isWater([x, 0]))).toEqual([]);
    expect(lift.supports.length).toBeGreaterThan(3);
  });

  it("joins what the tiles cut and has the same pylons whichever way they hold it", () => {
    const lifts = buildLifts([piece(500, 0), piece(500.4, 1200)], slope);
    expect(lifts).toHaveLength(1);
    expect(places(lifts[0])).toEqual(places(buildLifts([piece(0, 1200)], slope)[0]));
    expect(places(buildLifts([piece(1200, 0)], slope)[0])).toEqual(places(buildLifts([piece(0, 1200)], slope)[0]));
  });

  it("joins what coarser tiles cut, whose points are off by more, and tells what is only a line", () => {
    const parts = (cut: boolean): LiftPiece[] => [
      piece(0, 1500, { coarse: 10, tileZoom: 11, cut: [false, cut], points: [[0, 0], [1500, 6]] }), // prettier-ignore
      piece(1505, 3000, { coarse: 5, tileZoom: 12, cut: [cut, false] }),
    ];
    const [lift, ...others] = buildLifts(parts(true), slope);
    expect(others).toHaveLength(0);
    expect(lift).toMatchObject({ whole: true, coarse: 10 });
    expect(lift.length).toBeCloseTo(3000, 0);
    // A station that two lifts share lies on no edge.
    expect(buildLifts(parts(false), slope)).toHaveLength(2);
    // Where a part of it is in a finer tile, it is built.
    const [first, second] = parts(true);
    expect(buildLifts([first, { ...second, coarse: undefined }], slope)[0].coarse).toBeUndefined();
  });

  it("keeps two lifts that share a station apart", () => {
    const other: Point[] = [
      [800, 0],
      [1100, 700],
    ];
    expect(buildLifts([piece(0, 800), piece(0, 0, { points: other })], slope)).toHaveLength(2);
  });

  it("leaves a part of a lift to the one known whole", () => {
    const part = piece(0, 600, { open: [false, true] });
    expect(buildLifts([part], slope)[0].whole).toBe(false);
    expect(buildLifts([part], slope, undefined, () => true)).toEqual([]);
    expect(buildLifts([piece(0, 600)], slope, undefined, () => true)).toHaveLength(1);
  });
});

describe("buildLiftMesh", () => {
  const partsOf = (kind: LiftKind, grow?: number) => {
    const mesh = buildLiftMesh(buildLifts([piece(0, 900, { kind })], slope), grow);
    expect(mesh.every(Number.isFinite)).toBe(true);
    const parts = new Set<string>();
    for (let i = 7; i < mesh.length; i += VERTEX_FLOATS) parts.add(LIFT_PARTS[mesh[i]]);
    return { parts, triangles: mesh.length / VERTEX_FLOATS / 3 };
  };

  it("hangs cabins on a gondola and chairs on a chairlift", () => {
    expect(partsOf("gondola").parts).toContain("cabin");
    expect(partsOf("chair_lift").parts).not.toContain("cabin");
    expect(partsOf("chair_lift").parts).toContain("chair");
  });

  it("stays light, for every kind and from far away too", () => {
    for (const kind of Object.keys(LIFT_PROFILES) as LiftKind[]) expect(partsOf(kind, 4).triangles).toBeLessThan(3500);
  });
});
