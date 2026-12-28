import { describe, expect, it } from "vitest";
import { BRIDGE_PARTS } from "../src/bridges/frames";
import { buildMesh } from "../src/bridges/mesh";
import { VERTEX_FLOATS } from "../src/mesh";
import { buildBridges, type Bridge } from "../src/bridges/network";
import { placeTowers, runsOf, towersOf, type KnownRun } from "../src/bridges/structures";
import { structureOf, type BridgePiece, type BridgeStructure, type Point } from "../src/bridges/types";

const FLAT = () => 0;
/** Banks 20 m above a river between x = 0 and `length`. */
const river = (length: number) => (x: number) => (x > 5 && x < length - 5 ? 0 : 20);
const line = (from: number, to: number, y = 0): Point[] => [
  [from, y],
  [to, y],
];
const piece = (points: Point[], structure?: BridgeStructure, extra: Partial<BridgePiece> = {}): BridgePiece => ({
  points,
  kind: "primary",
  structure,
  ...extra,
});

function vertices(mesh: Float32Array) {
  return Array.from({ length: mesh.length / VERTEX_FLOATS }, (_, i) => {
    const [x, y, base, offset, nx, ny, nz, part] = mesh.subarray(i * VERTEX_FLOATS, (i + 1) * VERTEX_FLOATS);
    return { x, y, base, offset, z: base + offset, n: [nx, ny, nz], part: BRIDGE_PARTS[part] };
  });
}
const build = (structure: BridgeStructure | undefined, length: number, ground: (x: number) => number = river(length), extra: Partial<BridgePiece> = {}) =>
  vertices(buildMesh(buildBridges([piece(line(0, length), structure, extra)], ground)));
const top = (all: ReturnType<typeof vertices>) => Math.max(...all.map((v) => v.z));

describe("structureOf", () => {
  it("takes the known values only", () => {
    expect(structureOf({ structure: "truss" })).toBe("truss");
    expect(structureOf({ structure: "girder" })).toBeUndefined();
    expect(structureOf(null)).toBeUndefined();
  });
});

describe("runsOf", () => {
  const runs = (...pieces: BridgePiece[]) =>
    runsOf(buildBridges(pieces, FLAT)[0]).map(({ structure, from, to }) => [structure, Math.round(from), Math.round(to)]);

  it("splits a bridge where OSM says that it is built in another way", () => {
    expect(runs(piece(line(0, 100), "beam"), piece(line(100, 300), "suspension"), piece(line(400, 300), "beam"))).toEqual([
      ["beam", 0, 100],
      ["suspension", 100, 300],
      ["beam", 300, 400],
    ]);
  });

  it("closes a short gap in the tags", () => {
    expect(runs(piece(line(0, 100), "arch"), piece(line(100, 120)), piece(line(120, 300), "arch"))).toEqual([["arch", 0, 300]]);
  });
});

describe("towers", () => {
  it("stand on the banks of the water, or where a usual bridge has them", () => {
    expect(towersOf("suspension", 0, 1000, [500, 800])!.at).toEqual([500, 800]);
    expect(towersOf("suspension", 0, 1000)!.at).toEqual([200, 800]);
    expect(towersOf("cable-stayed", 0, 1000, [500, 800])!.at).toEqual([500, 800]);
    expect(towersOf("cable-stayed", 0, 150)!.at).toHaveLength(1);
    expect(towersOf("cable-stayed", 0, 2400)!.at).toHaveLength(7);
    expect(towersOf("suspension", 0, 15)).toBeUndefined();
    expect(towersOf("beam", 0, 1000)).toBeUndefined();
  });

  const bridgeOf = (from: number, to: number, open: [boolean, boolean], y = 0): Bridge =>
    buildBridges([piece(line(from, to, y), "suspension", { open })], FLAT)[0];
  const xs = (bridge: Bridge, known?: KnownRun[], isWater?: (p: Point) => boolean) =>
    placeTowers(
      [bridge],
      known,
      isWater,
    )(bridge, runsOf(bridge)[0])?.at.map((s) => Math.round(bridge.stations[0].x + s * Math.sign(bridge.stations[1].x - bridge.stations[0].x)));

  it("stay where they are when an end goes out of view", () => {
    const known: KnownRun[] = [];
    expect(xs(bridgeOf(0, 1000, [false, false]), known)).toEqual([200, 800]);
    expect(xs(bridgeOf(0, 700, [false, true]), known)).toEqual([200, 800]);
    expect(xs(bridgeOf(900, 300, [true, true]), known)).toEqual([800, 200]);
    // Another bridge farther up the river.
    expect(xs(bridgeOf(0, 700, [false, true], 200), known)).toEqual([140, 560]);
  });

  it("keep a first guess until the bridge is in view", () => {
    const known: KnownRun[] = [];
    expect(xs(bridgeOf(0, 100, [false, true]), known)).toBeUndefined();
    expect(xs(bridgeOf(0, 500, [false, true]), known)).toEqual([100, 400]);
    expect(xs(bridgeOf(0, 800, [false, true]), known)).toEqual([100, 400]);
    expect(xs(bridgeOf(0, 1000, [false, false]), known)).toEqual([200, 800]);
    expect(known).toHaveLength(1);
  });

  it("need only the banks in view", () => {
    const isWater = ([x]: Point) => x >= 300 && x <= 600;
    const known: KnownRun[] = [];
    expect(xs(bridgeOf(100, 800, [true, true]), known, isWater)).toEqual([300, 600]);
    expect(known[0].whole).toBe(true);
  });
});

describe("the mesh of a typed bridge", () => {
  it("has unit normals and finite numbers whatever the type and length", () => {
    for (const structure of [
      "arch",
      "boardwalk",
      "cable-stayed",
      "covered",
      "floating",
      "humpback",
      "simple-suspension",
      "suspension",
      "trestle",
      "truss",
    ] as const)
      for (const length of [6, 40, 300])
        for (const kind of ["primary", "railway", "path"] as const)
          for (const v of build(structure, length, river(length), { kind })) {
            expect(Number.isFinite(v.x + v.y + v.z), `${structure} ${length} ${kind}`).toBe(true);
            expect(Math.hypot(...v.n)).toBeCloseTo(1);
          }
  });

  it("stands high above the deck only where cables or a truss carry it", () => {
    const plain = top(build(undefined, 300));
    expect(top(build("suspension", 300))).toBeGreaterThan(plain + 15);
    expect(top(build("cable-stayed", 300))).toBeGreaterThan(plain + 20);
    expect(top(build("truss", 300, () => 0))).toBeGreaterThan(top(build(undefined, 300, () => 0)) + 4);
    for (const structure of ["beam", "arch", "movable", "viaduct"] as const) expect(top(build(structure, 300))).toBeCloseTo(plain, 1);
  });

  it("puts the truss of a high bridge under the deck", () => {
    const high = (x: number) => (x > 5 && x < 295 ? 0 : 40);
    const all = build("truss", 300, high);
    expect(top(all)).toBeCloseTo(top(build(undefined, 300, high)), 1);
    expect(all.some((v) => v.part === "steel" && v.z < 35)).toBe(true);
  });

  it("has no piers in the water between towers", () => {
    const inWater = (structure?: BridgeStructure) => build(structure, 300).filter((v) => v.z < 1 && v.x > 75 && v.x < 225).length;
    expect(inWater("suspension")).toBe(0);
    expect(inWater()).toBeGreaterThan(0);
  });

  it("builds a bridge without a type, or of an unknown one, as before", () => {
    expect(build("beam", 200)).toEqual(build(undefined, 200));
    expect(build(undefined, 200).some((v) => v.part === "steel")).toBe(false);
  });

  it("stands a railway on round arches only where it is a viaduct, however high", () => {
    const high = (x: number) => (x > 5 && x < 295 ? 0 : 60);
    const rail = (structure?: BridgeStructure) => build(structure, 300, high, { kind: "railway" });
    expect(rail()).toEqual(rail("beam"));
    // Only the underside of an arch leans.
    const leans = (all: ReturnType<typeof vertices>) => all.some(({ n: [x, , z] }) => Math.abs(x) > 0.05 && z < -0.5);
    expect(leans(rail())).toBe(false);
    expect(leans(rail("viaduct"))).toBe(true);
  });

  it("gives decks side by side one pair of towers, outside all of them", () => {
    const pieces = [piece(line(0, 300, 0), "suspension"), piece(line(0, 300, 14), "suspension"), piece(line(300, 0, 20), "suspension", { kind: "path" })];
    const all = vertices(buildMesh(buildBridges(pieces, river(300))));
    const high = all.filter((v) => v.z > 40 && v.part === "structure");
    expect(high.length).toBeGreaterThan(0);
    // Nothing of a leg between the decks; only beams go across.
    const legs = new Set(high.filter((v) => Math.abs(v.n[0]) > 0.9).map((v) => Math.round(v.y)));
    expect(Math.min(...legs)).toBeLessThan(-4);
    expect(Math.max(...legs)).toBeGreaterThan(20);
    expect([...legs].filter((y) => y > 0 && y < 20)).toEqual([]);
  });

  it("lets a rope bridge hang and a floating one lie on the water", () => {
    const middle = (structure: BridgeStructure, length: number) => {
      const { stations } = buildBridges([piece(line(0, length), structure, { kind: "path" })], river(length))[0];
      const { base, camber } = stations[stations.length >> 1];
      return base + camber;
    };
    expect(middle("simple-suspension", 100)).toBeCloseTo(15, 0);
    expect(middle("floating", 1000)).toBeCloseTo(2.5, 1);
    expect(middle("beam", 100)).toBeGreaterThanOrEqual(20);
  });
});
