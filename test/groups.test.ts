import { describe, expect, it } from "vitest";
import { BRIDGE_PARTS } from "../src/bridges/frames";
import type { OutlinesAt } from "../src/bridges/groups";
import { buildMesh } from "../src/bridges/mesh";
import { VERTEX_FLOATS } from "../src/mesh";
import { buildBridges, type Bridge } from "../src/bridges/network";
import type { BridgeKind, BridgePiece, Ground } from "../src/bridges/types";

/** A valley 20 m deep, its northern bank 2 m higher per 10 m to the north. */
const slope: Ground = (x, y) => (x <= 0 || x >= 400 ? 100 : 80) + y / 5;
const way = (kind: BridgeKind, y: number, extra: Partial<BridgePiece> = {}): BridgePiece => ({
  kind,
  points: [
    [0, y],
    [400, y],
  ],
  ...extra,
});
const one: OutlinesAt = () => [1];
const build = (pieces: BridgePiece[], outlinesAt?: OutlinesAt) => buildBridges(pieces, slope, undefined, [], undefined, outlinesAt);
const middle = ({ stations }: Bridge) => {
  const { base, camber } = stations[stations.length >> 1];
  return base + camber;
};
const of = (bridges: Bridge[], kind: BridgeKind) => bridges.find((b) => b.kind === kind)!;

describe("ways side by side on one bridge", () => {
  const three = [way("railway", 14), way("primary", 0), way("path", -12)];

  it("have the height of the road, if one outline is around them", () => {
    const bridges = build(three, one);
    const road = of(bridges, "primary");
    for (const kind of ["railway", "path"] as const) {
      expect(middle(of(bridges, kind))).toBeCloseTo(middle(road));
      expect(of(bridges, kind).stations[25].host).toBe(road);
    }
    expect(road.stations[25].host).toBeUndefined();
  });

  it("stay on the ground at their own ends and get there gently", () => {
    const { stations } = of(build(three, one), "railway");
    expect(stations[0].base).toBeCloseTo(102.8);
    for (let i = 1; i < stations.length; i++)
      expect(Math.abs(stations[i].base - stations[i - 1].base) / (stations[i].at - stations[i - 1].at)).toBeLessThan(0.08);
  });

  it("are bridges of their own without an outline, in two outlines, or on two layers", () => {
    const apart = middle(of(build(three), "railway"));
    expect(apart).toBeGreaterThan(middle(of(build(three), "primary")) + 2);
    expect(
      middle(
        of(
          build(three, (_x, y) => [y > 7 ? 1 : 2]),
          "railway",
        ),
      ),
    ).toBeCloseTo(apart);
    expect(of(build([way("railway", 14, { layer: 2 }), way("primary", 0, { layer: 1 })], one), "railway").stations[25].host).toBeUndefined();
  });

  it("belong together also where one of them has no layer", () => {
    const bridges = build([way("tram", 14), way("primary", 0, { layer: 1 })], (_x, _y, layer) => (layer < 2 ? [1] : []));
    expect(middle(of(bridges, "tram"))).toBeCloseTo(middle(of(bridges, "primary")));
  });

  it("belong together without an outline where their decks touch", () => {
    const bridges = build([way("railway", 8), way("primary", 0)]);
    expect(middle(of(bridges, "railway"))).toBeCloseTo(middle(of(bridges, "primary")));
    // Touching, but one of them is known to be another bridge.
    const other = build([way("railway", 8), way("primary", 0)], (_x, y) => [y > 4 ? 1 : 2]);
    expect(middle(of(other, "railway"))).toBeGreaterThan(middle(of(other, "primary")) + 1);
  });

  it("take along what goes on from them, without a step", () => {
    const bridges = build(
      [
        way("primary", 0),
        {
          kind: "railway",
          points: [
            [0, 14],
            [200, 14],
          ],
        },
        {
          kind: "light_rail",
          points: [
            [200, 14],
            [300, 60],
            [400, 90],
          ],
        },
      ],
      (_x, y) => (y < 20 ? [1] : []),
    );
    const [rail, on] = [of(bridges, "railway"), of(bridges, "light_rail")];
    const [end, start] = [rail.stations[rail.stations.length - 1], on.stations[0]];
    expect(start.base + start.camber).toBeCloseTo(end.base + end.camber);
    expect(end.host?.kind).toBe("primary");
  });

  /** Heights of the vertices of the mesh between x = 100 and 300, by their place across the bridge. */
  const across = (bridges: Bridge[]) => {
    const mesh = buildMesh(bridges);
    return Array.from({ length: mesh.length / VERTEX_FLOATS }, (_, i) => {
      const [x, y, base, offset] = mesh.subarray(i * VERTEX_FLOATS);
      return { x, y, z: base + offset, part: BRIDGE_PARTS[mesh[i * VERTEX_FLOATS + 7]] };
    }).filter(({ x }) => x > 100 && x < 300);
  };

  it("have no parapets between them, and one row of piers", () => {
    const light = [way("light_rail", 14), way("primary", 0), way("path", -12)];
    const [joined, apart] = [build(light, one), build(light)].map((bridges) => ({ all: across(bridges), deck: middle(of(bridges, "primary")) }));
    const parapets = ({ all, deck }: typeof joined, from: number, to: number) =>
      all.filter(({ y, z }) => y > from && y < to && z > deck + 0.8 && z < deck + 1.6).length;
    expect(parapets(joined, 4, 7)).toBe(0);
    expect(parapets(apart, 4, 7)).toBeGreaterThan(0);
    // The outer ones stay.
    expect(parapets(joined, -14, -13)).toBeGreaterThan(0);
    // Feet of piers stand at as many places along the bridge as the road alone would have.
    const rows = ({ all }: typeof joined) => new Set(all.filter(({ z }) => z < 80).map(({ x }) => Math.round(x / 5))).size;
    expect(rows(joined)).toBeLessThanOrEqual(rows({ all: across(build([way("primary", 0)])), deck: 0 }));
  });
});
