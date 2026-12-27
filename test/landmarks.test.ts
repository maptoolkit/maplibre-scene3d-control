import { describe, expect, it } from "vitest";
import { buildBridges } from "../src/bridges/network";
import type { BridgePiece, Point } from "../src/bridges/types";
import { above } from "../src/groundLines";
import { comeDown, Decks, decksOf, meetings, onDecks, onModel, type Deck } from "../src/landmarks/decks";

/** Degrees stand for metres here. */
const toLocal = ([x, y]: number[]): Point => [x, y];
const flat = () => 0;
const deck = (over: Partial<Deck> = {}): Deck => ({
  id: "Q1",
  ground: 0,
  width: 10,
  carries: ["road", "path"],
  line: [
    { p: [0, 0], height: 6 },
    { p: [100, 0], height: 8 },
  ],
  ...over,
});
const way = (points: Point[], over: Partial<BridgePiece> = {}): BridgePiece => ({
  points,
  kind: "primary",
  layer: 1,
  properties: { type: "primary", crossing: "bridge", landmark: 1 },
  ...over,
});
const lift = (pieces: BridgePiece[], decks: Deck[], ground = flat) => onDecks(pieces, new Decks(decks, pieces), ground);
const heights = (stations: { base: number; camber: number }[]) => stations.map(({ base, camber }) => base + camber);

describe("decksOf", () => {
  const properties = { id: "Q1", anchor_lng: 50, anchor_lat: 0, width: 7, carries: "road,path", line: "0,0,6;100,0,8" };

  it("reads a deck once, however many tiles hold it, with the terrain at its anchor", () => {
    const decks = decksOf([properties, { ...properties }], toLocal, (x) => (x === 50 ? 120 : 0));
    expect(decks).toEqual([deck({ width: 7, ground: 120 })]);
  });

  it("leaves out what it cannot read, and a deck whose terrain has not loaded", () => {
    expect(decksOf([{ ...properties, line: "0,0;100,0" }, { id: "Q2" }], toLocal, flat)).toEqual([]);
    expect(decksOf([properties], toLocal, () => undefined)).toEqual([]);
  });
});

describe("onDecks", () => {
  it("lifts a way where it runs on the deck, and leaves the rest of it whole", () => {
    const { ways, rest } = lift([way([[-50, 0], [150, 0]])], [deck()]); // prettier-ignore
    expect(ways).toHaveLength(1);
    const { stations } = ways[0];
    expect(stations[0].x).toBeCloseTo(0, 0);
    expect(stations[stations.length - 1].x).toBeCloseTo(100, 0);
    expect(heights(stations)[0]).toBeCloseTo(6.25, 1);
    expect(heights(stations)[stations.length - 1]).toBeCloseTo(8.25, 1);
    expect(rest.map(({ points }) => [points[0][0], points[points.length - 1][0]].map((x) => Math.round(x) + 0))).toEqual([[-50, 0], [100, 150]]); // prettier-ignore
  });

  it("puts a sidewalk beside the middle at the height of the deck there, and no way that crosses below", () => {
    const { ways, rest } = lift([way([[0, 6], [100, 6]], { kind: "path" }), way([[50, -50], [50, 50]])], [deck()]); // prettier-ignore
    expect(ways).toHaveLength(1);
    expect(heights(ways[0].stations)[0]).toBeCloseTo(6.25, 1);
    expect(rest).toHaveLength(1);
  });

  it("counts the heights from the anchor, wherever the terrain is", () => {
    const { ways } = lift([way([[0, 0], [100, 0]])], [deck({ ground: 200 })], (x?: number) => 190 + (x ?? 0) / 10); // prettier-ignore
    expect(ways[0].stations.every(({ base }) => base === 200)).toBe(true);
  });

  describe("with decks over each other", () => {
    const walkway = deck({ width: 3, carries: ["path"], line: [{ p: [20, 4], height: 45 }, { p: [80, 4], height: 45 }] }); // prettier-ignore
    const line: Point[] = [[20, 4], [80, 4]]; // prettier-ignore
    const top = (kind: BridgePiece["kind"], layer: number, others: BridgePiece[]) => {
      const pieces = [way(line, { kind, layer }), ...others];
      return Math.max(...heights(lift(pieces, [deck(), walkway]).ways[0].stations));
    };
    const road = way([[0, 0], [100, 0]]); // prettier-ignore
    const passage = way([[0, 0], [10, 0]], { layer: 0 }); // prettier-ignore

    it("takes the way of the higher layer to the higher deck", () => {
      expect(top("path", 2, [road])).toBeCloseTo(45.25);
      expect(top("path", 1, [road, way(line, { kind: "path", layer: 2 })])).toBeLessThan(9);
      expect(top("path", 1, [road, passage, way(line, { kind: "path", layer: 2 })])).toBeLessThan(9);
    });

    it("keeps a road off a deck that carries none", () => {
      expect(top("primary", 5, [])).toBeLessThan(9);
    });
  });
});

describe("comeDown", () => {
  const ground = { points: [[100, 0], [400, 0]] as Point[], width: 8, family: "road" as const }; // prettier-ignore

  it("takes the way down to the ground along the way that goes on, no steeper than it must", () => {
    const { ways } = lift([way([[0, 0], [100, 0]])], [deck({ line: [{ p: [0, 0], height: 2 }, { p: [100, 0], height: 2 }] })]); // prettier-ignore
    comeDown(ways, [], [ground], flat, 1);
    const { stations, approach, length } = ways[0];
    expect(approach[0]).toBe(0); // nothing goes on there
    expect(approach[1]).toBeCloseTo(2.25 / 0.08, 0);
    expect(length).toBeCloseTo(100 + approach[1], 0);
    expect(heights(stations)[stations.length - 1]).toBeCloseTo(0);
    expect(stations.every(({ at }, i) => !i || at > stations[i - 1].at)).toBe(true);
    // The ground gives up what is above it.
    const [span] = above(stations, 1);
    expect(span[0][0]).toBe(0);
    expect(span[span.length - 1][0]).toBeGreaterThan(110);
  });

  it("stays up where a bridge goes on, and where the ground is far below", () => {
    const at = (height: number, others: BridgePiece[]) => {
      const { ways } = lift([way([[0, 0], [100, 0]])], [deck({ line: [{ p: [0, 0], height }, { p: [100, 0], height }] })]); // prettier-ignore
      comeDown(ways, others, [ground], flat, 1);
      return ways[0].approach[1];
    };
    expect(at(2, [way([[100, 0], [200, 0]])])).toBe(0); // prettier-ignore
    // One that ends there as well does not go on.
    expect(at(2, [way([[0, 20], [100, 0]])])).toBeGreaterThan(20); // prettier-ignore
    expect(at(45, [])).toBe(0);
  });
});

describe("a bridge beside a landmark", () => {
  it("joins the deck at its height and comes down to the ground at its other end", () => {
    const { ways } = lift([way([[0, 0], [100, 0]])], [deck()]); // prettier-ignore
    const met = meetings(ways)("primary", [100, 0])!;
    expect(met.base + met.camber).toBeCloseTo(8.25, 1);
    const [bridge] = buildBridges([{ points: [[100, 0], [400, 0]], kind: "primary", layer: 1, meets: [8.25, undefined] }], flat); // prettier-ignore
    expect(bridge.abutment).toEqual([false, true]);
    expect(heights(bridge.stations)[0]).toBeCloseTo(8.25);
    expect(heights(bridge.stations)[bridge.stations.length - 1]).toBeCloseTo(0);
  });
});

describe("above", () => {
  it("cuts where the way leaves the ground and where it is back", () => {
    const at = (x: number, height: number) => ({ x, y: 0, at: x, layer: 0, ground: 0, base: 0, camber: height });
    const spans = above([at(0, 0), at(10, 0.6), at(20, 0.6), at(30, 0), at(40, 0), at(50, 0.6)], 1);
    expect(spans).toHaveLength(2);
    expect([spans[0][0][0], spans[0][spans[0].length - 1][0]].map(Math.round)).toEqual([5, 25]);
    expect(Math.round(spans[1][0][0])).toBe(45);
  });
});

describe("onModel", () => {
  it("counts a way on a landmark only in tiles that have the models: the coarser ones of the distance get a generic bridge", () => {
    const properties = { landmark: 1 };
    expect([13, 14, 15, 16].map((tileZoom) => onModel({ properties, tileZoom }))).toEqual([false, false, true, true]);
    expect(onModel({ properties: {}, tileZoom: 15 })).toBe(false);
  });
});
