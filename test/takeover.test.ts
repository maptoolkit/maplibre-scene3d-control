import { describe, expect, it } from "vitest";
import type { Scope, TileFeature } from "../src/MeshLayer";
import type { Point } from "../src/bridges/types";
import type { GroundCut } from "../src/groundLines";
import { Takeover } from "../src/RoadLayer";

const COURSE: Point[] = [
  [0, 0],
  [100, 0],
];
const way = (id: number, properties: Record<string, unknown>) =>
  ({ id, properties, geometry: { type: "LineString", coordinates: COURSE } }) as unknown as TileFeature;
/** A street right above a tunnel. */
const TUNNEL = way(1, { type: "path", crossing: "tunnel" });
const STREET = way(2, { type: "minor" });
const same = (p: Point) => p;
const scope = { loaded: true, flat: false, toMercator: same, fromMercator: same, toLngLat: (p: Point) => ({ toArray: () => p }) } as unknown as Scope;

describe("Takeover", () => {
  const hidden = (taken: { lines?: Point[][]; tunnels?: Point[][] }) => {
    let cut: GroundCut | undefined;
    const query = (filter: unknown) => {
      const text = JSON.stringify(filter);
      if (text.startsWith('["in",["id"]'))
        return [TUNNEL, STREET].filter(({ id }) => (filter as [string, unknown, [string, number[]]])[2][1].includes(id as number));
      return text.includes('["bridge","tunnel"]') ? [STREET] : [TUNNEL];
    };
    new Takeover((c) => (cut = c)).settle("tunnels", { lines: [], tunnels: [], onFlat: false, ...taken }, scope, () => [{ points: COURSE }], query);
    return cut?.ids;
  };

  it("takes a tunnel, not the street above it", () => {
    expect(hidden({ tunnels: [COURSE] })).toEqual([1]);
  });

  it("takes the way on the ground under a deck, not the tunnel below", () => {
    expect(hidden({ lines: [COURSE] })).toEqual([2]);
  });
});
