import { describe, expect, it } from "vitest";
import { buildBridges, type Bridge } from "../src/bridges/network";
import { flareAt } from "../src/bridges/frames";
import { platformsBeside } from "../src/bridges/platforms";
import type { BridgePiece, Point } from "../src/bridges/types";
import { StyleLines } from "../src/styleLines";

const line = (y: number, from: number, to: number): Point[] => [
  [from, y],
  [to, y],
];
const platform = (points: Point[]): BridgePiece => ({ points, kind: "path", layer: 1 });
const valley = (x: number) => (x > 0 && x < 200 ? 0 : 10);
const tracks = buildBridges([{ points: line(0, 0, 200), kind: "light_rail", layer: 2 }], valley);
const deck = (s: { base: number; camber: number }) => s.base + s.camber;

describe("platforms on bridges", () => {
  it("are level with the track beside them, whatever their layer", () => {
    const [{ bridge }] = platformsBeside([platform(line(5, 60, 140))], tracks, valley);
    expect(bridge.length).toBeCloseTo(80);
    for (const s of bridge.stations)
      expect(deck(s)).toBeCloseTo(deck(tracks[0].stations.reduce((a, b) => (Math.abs(b.x - s.x) < Math.abs(a.x - s.x) ? b : a))), 0);
  });

  it("stay on the ground without a track beside them all along, or with one that is low", () => {
    expect(platformsBeside([platform(line(40, 60, 140)), platform(line(5, 150, 260))], tracks, valley)).toEqual([]);
    expect(platformsBeside([platform(line(5, 60, 140))], tracks, () => 9)).toEqual([]);
  });

  it("are one deck where tiles overlap", () => {
    const found = platformsBeside([platform(line(5, 60, 110)), platform(line(5, 100, 140))], tracks, valley);
    expect(found).toHaveLength(1);
    expect(found.reduce((sum, { bridge }) => sum + bridge.length, 0)).toBeCloseTo(80, 0);
  });
});

describe("the ends of a deck", () => {
  it("get as wide as the road on the ground", () => {
    const at = (flare: Bridge["flare"], d: number) => flareAt({ flare, length: 200 } as Bridge, d);
    expect([0, 100, 200].map((d) => at([1.5, 1], d))).toEqual([1.5, 1, 1]);
    expect(at([1.5, 1], 15)).toBeCloseTo(1.25);
    expect(at(undefined, 0)).toBe(1);
  });

  it("know how wide MapLibre draws a road in a tile of another zoom", () => {
    const width = (value: unknown) =>
      new StyleLines([
        {
          id: "road",
          type: "line",
          source: "mtk",
          "source-layer": "road",
          filter: ["has", "type"],
          paint: { "line-color": "#000", "line-width": value },
        } as never,
      ]);
    const byZoom = (high: unknown) => ["interpolate", ["exponential", 1.6], ["zoom"], 6, 1, 19, high];
    const look = { properties: { type: "motorway" }, tileZoom: 15 };
    const both = width(byZoom(["match", ["get", "type"], "motorway", 60, 40]));
    // In a tile of zoom 18 the width is that of zoom 18, in pixels of the map's zoom.
    expect(both.reachOf(look, 17, 0, {}, 18)).toBeCloseTo(both.reachOf(look, 18, 0) * 2);
    expect(both.reachOf(look, 17, 0, {}, 17)).toBeCloseTo(both.reachOf(look, 17, 0));
    const zoomOnly = width(byZoom(60));
    expect(zoomOnly.reachOf(look, 17, 0, {}, 18)).toBeCloseTo(zoomOnly.reachOf(look, 17, 0));
  });
});
