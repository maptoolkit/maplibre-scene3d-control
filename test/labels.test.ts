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
    expect(placed(labels([line([[200, -300], [200, 300]])]))).toEqual([]); // prettier-ignore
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

  describe("with another deck over it", () => {
    const over = (points: Point[]) => buildBridges([{ points: [[0, 0], [400, 0]], kind: "motorway" }, { points, kind: "railway", layer: 2 }], (x, y) => (Math.abs(y) >= 200 ? 110 : trench(x))); // prettier-ignore
    const names = (points: Point[]) => {
      const bridges = over(points);
      const road = [line([[0, 0], [400, 0]], { symbols: false })]; // prettier-ignore
      return placed(deckLabels(bridges, road, scope).features).map((f) => f.geometry.coordinates as number[][]);
    };
    /** Where the symbol is: in the middle of its line. */
    const middles = (lines: number[][][]) => lines.map((l) => (l[0][0] + l[l.length - 1][0]) / 2);

    it("puts the name beside a railway that crosses above", () => {
      const across = middles(names([[200, -200], [200, 200]])); // prettier-ignore
      expect(across.length).toBeGreaterThan(0);
      for (const x of across) expect(Math.abs(x - 200)).toBeGreaterThan(15);
    });

    it("leaves the names out where the other deck covers it all along", () => {
      expect(names([[0, 0], [400, 0]])).toEqual([]); // prettier-ignore
    });
  });

  it("blocks the name of a street below, also of a low deck without a name", () => {
    const low = buildBridges([{ points: [[0, 0], [60, 0]], kind: "railway" }], () => 100); // prettier-ignore
    const street = line([[30, -100], [30, 100]], { properties: { type: "secondary", name: "Kingston Street" } }); // prettier-ignore
    const { features } = deckLabels(low, [street], scope);
    expect(features).toHaveLength(1);
    expect(features[0].properties).toMatchObject({ [LABEL_SOURCE]: BLOCKER, [LABEL_HEIGHT]: 100 });
    expect(features[0].geometry.coordinates).toEqual([30, 0]);
  });
});
