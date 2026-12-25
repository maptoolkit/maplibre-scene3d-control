import { describe, expect, it } from "vitest";
import { BRIDGE_PARTS, buildMesh, VERTEX_FLOATS } from "../src/bridges/mesh";
import { buildBridges } from "../src/bridges/network";
import { longSpans } from "../src/bridges/spans";
import type { BridgeKind, BridgePiece, Point } from "../src/bridges/types";

const line = (length: number, y = 0, extra: Partial<BridgePiece> = {}): BridgePiece => ({
  points: [
    [0, y],
    [length, y],
  ],
  kind: "primary",
  ...extra,
});
/** Banks 10 m above the water, which lies between two x. */
const river = (from: number, to: number) => ({ ground: (x: number) => (x > from && x < to ? 0 : 10), isWater: ([x]: Point) => x > from && x < to });
const build = (pieces: BridgePiece[], { ground, isWater }: ReturnType<typeof river>, known?: Parameters<typeof longSpans>[2]) => {
  const bridges = buildBridges(pieces, ground);
  return { bridges, ...longSpans(bridges, isWater, known) };
};
const formOf = (length: number, width: number, kind: BridgeKind = "primary") => {
  const { bridges, spans } = build([line(length, 0, { kind })], river((length - width) / 2, (length + width) / 2));
  return spans.get(bridges[0])?.form;
};
/** The x of all vertices of the structure that reach into the ground. */
const feet = (mesh: Float32Array) => {
  const xs: number[] = [];
  for (let i = 0; i < mesh.length; i += VERTEX_FLOATS) if (mesh[i + 3] === -4 && mesh[i + 7] === BRIDGE_PARTS.indexOf("structure")) xs.push(mesh[i]);
  return xs;
};

describe("longSpans", () => {
  it("leaves bridges on piers unless the water is too wide for them", () => {
    expect(formOf(200, 100)).toBeUndefined();
    expect(formOf(300, 200)).toBe("arch");
    expect(formOf(600, 350)).toBe("stayed");
    expect(formOf(1500, 900)).toBe("suspension");
    expect(formOf(4000, 3500)).toBeUndefined();
  });

  it("crosses wide water by rail on a row of arches", () => {
    const { bridges, spans } = build([line(600, 0, { kind: "railway" })], river(50, 550));
    expect(spans.get(bridges[0])).toMatchObject({ form: "arch", bays: 3 });
  });

  it("leaves ramps alone, and bridges whose other shore has not loaded", () => {
    expect(build([line(400, 0, { ramp: true, kind: "motorway" })], river(50, 350)).spans.size).toBe(0);
    expect(build([line(400, 0, { open: [false, true] })], river(50, 500)).spans.size).toBe(0);
  });

  it("keeps the construction of a bridge that is only partly loaded any more", () => {
    const water = river(100, 500);
    const { found } = build([line(600)], water);
    expect(found).toHaveLength(1);
    const { bridges, spans } = build([line(300, 0, { open: [false, true] })], water, found);
    const span = spans.get(bridges[0])!;
    expect(span.form).toBe("stayed");
    expect(span.from).toBeCloseTo(108, 0);
    expect(span.to).toBeCloseTo(492, 0);
    const mesh = buildMesh(bridges, [], spans);
    for (let i = 0; i < mesh.length; i += VERTEX_FLOATS) expect(mesh[i]).toBeLessThan(310);
  });

  it("gives carriageways side by side one construction, outside of both", () => {
    // Drawn in opposite directions, as in OSM.
    const back = { ...line(600, 14), points: [...line(600, 14).points].reverse() };
    const { bridges, spans, found } = build([line(600), back], river(150, 450));
    expect(found).toHaveLength(1);
    const [a, b] = bridges.map((bridge) => spans.get(bridge)!);
    expect(a.planes).toEqual([undefined, 5]);
    expect(b.planes).toEqual([undefined, 5]);
    expect(a.reach[0] + b.reach[0]).toBeCloseTo(14);
    const ys = [...buildMesh(bridges, [], spans)].filter((_, i) => i % VERTEX_FLOATS === 1);
    expect(Math.min(...ys)).toBeLessThan(-6);
    expect(Math.max(...ys)).toBeGreaterThan(20);
  });

  it("has no piers in the long span", () => {
    const { bridges, spans } = build([line(600)], river(150, 450));
    const { from, to } = spans.get(bridges[0])!;
    expect(feet(buildMesh(bridges)).some((x) => x > from + 5 && x < to - 5)).toBe(true);
    expect(feet(buildMesh(bridges, [], spans)).some((x) => x > from + 5 && x < to - 5)).toBe(false);
  });

  it("puts an arch under a road across a narrow, deep valley", () => {
    const valley = (x: number) => (x <= 0 || x >= 160 ? 100 : 100 - 70 * Math.sin((Math.PI * x) / 160));
    const bridges = buildBridges([line(160, 0, { kind: "minor" })], valley);
    const span = longSpans(bridges, () => false).spans.get(bridges[0])!;
    expect(span.form).toBe("deck-arch");
    // It springs from the slopes.
    expect(100 - valley(span.from)).toBeGreaterThanOrEqual(span.rise);
    expect(100 - valley(span.from)).toBeLessThan(span.rise + 15);
  });
});
