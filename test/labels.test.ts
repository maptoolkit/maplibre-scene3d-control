import { describe, expect, it } from "vitest";
import { BLOCKER, deckLabels, LABEL_HEIGHT, LABEL_KIND, LABEL_SOURCE, LABEL_ZOOM, type LabelLine } from "../src/bridges/labels";
import { buildBridges } from "../src/bridges/network";
import type { Point } from "../src/bridges/types";

/** A trench 40 m deep between x = 0 and 400. */
const trench = (x: number) => (x <= 0 || x >= 400 ? 100 : 60);
const bridge = (points: Point[] = [[0, 0], [400, 0]]) => buildBridges([{ points, kind: "motorway" }], trench); // prettier-ignore
const line = (points: Point[], extra: Partial<LabelLine> = {}): LabelLine => ({
  points,
  properties: { type: "motorway", name: "A1", ref: "A1" },
  sourceLayer: "road_label",
  name: true,
  symbols: true,
  ...extra,
});
const scope = { toLngLat: ([lng, lat]: Point) => ({ lng, lat }), exaggeration: 1, lat: 47 };
const labels = (lines: LabelLine[], options = scope) => deckLabels(bridge(), lines, options).features;
const placed = (features: ReturnType<typeof labels>) => features.filter((f) => f.properties[LABEL_SOURCE] !== BLOCKER);

describe("deckLabels", () => {
  it("puts the name of a road that goes on beyond the bridge onto the deck, at its height", () => {
    const names = placed(labels([line([[-900, 0], [900, 0]])])).filter((f) => f.properties[LABEL_KIND] === "name"); // prettier-ignore
    expect(names.length).toBeGreaterThan(0);
    for (const { properties, geometry } of names) {
      expect(properties).toMatchObject({ name: "A1", type: "motorway", [LABEL_SOURCE]: "road_label" });
      expect(properties[LABEL_HEIGHT]).toBeCloseTo(100, 0);
      for (const [x] of geometry.coordinates as number[][]) expect(x).toBeGreaterThanOrEqual(-1);
      for (const [x] of geometry.coordinates as number[][]) expect(x).toBeLessThanOrEqual(401);
    }
    expect(names.filter((f) => f.properties[LABEL_ZOOM] === 0)).toHaveLength(1);
  });

  it("keeps the direction of a one-way road", () => {
    const features = placed(labels([line([[400, 0], [0, 0]], { name: false })])); // prettier-ignore
    expect(features.length).toBeGreaterThan(0);
    for (const { geometry } of features) {
      const [first, ...rest] = geometry.coordinates as number[][];
      expect(first[0]).toBeGreaterThan(rest[rest.length - 1][0]);
    }
  });

  it("leaves out what crosses below, runs beside it or is another kind of road", () => {
    expect(labels([line([[200, -300], [200, 300]])])).toEqual([]); // prettier-ignore
    expect(labels([line([[0, 12], [400, 12]])])).toEqual([]); // prettier-ignore
    expect(labels([line([[0, 0], [400, 0]], { properties: { type: "railway", name: "S1" } })])).toEqual([]); // prettier-ignore
  });

  it("takes a route without a type", () => {
    expect(placed(labels([line([[0, 0], [400, 0]], { properties: { network: "rcn", ref: "R1" } })])).length).toBeGreaterThan(0); // prettier-ignore
  });

  it("follows the terrain's exaggeration and blocks the deck and the ground below it", () => {
    const features = labels([line([[0, 0], [400, 0]])], { ...scope, exaggeration: 2 }); // prettier-ignore
    expect(placed(features)[0].properties[LABEL_HEIGHT]).toBeCloseTo(200, 0);
    const blocked = new Set(features.filter((f) => f.properties[LABEL_SOURCE] === BLOCKER).map((f) => f.properties[LABEL_HEIGHT]));
    for (const h of [200, 120]) expect(blocked).toContain(h);
  });
});
