import { describe, expect, it } from "vitest";
import type { FilterSpecification, Map as MaplibreMap } from "maplibre-gl";
import { featureFilter } from "@maplibre/maplibre-gl-style-spec";
import { BridgeLayer } from "../src/bridges/BridgeLayer";
import { bridgeLineSteps } from "../src/bridges/lines";
import type { BridgePiece, Point } from "../src/bridges/types";
import type { DeckCourse } from "../src/appLines/onDecks";
import { finish, type Steps } from "../src/mesh";
import type { Ribbon } from "../src/styleLines";
import { joinCoarse } from "../src/tunnels/coarse";
import { tunnelSteps } from "../src/tunnels/tunnels";
import type { TunnelPiece } from "../src/tunnels/types";

/** The length of a tile's side at the equator: at zoom 10 a unit of the tile is 9.6 m. */
const tileM = (zoom: number) => 40075016 / 2 ** zoom;
const piece = (points: Point[], extra: Partial<TunnelPiece> = {}): TunnelPiece => ({
  points,
  kind: "motorway",
  ramp: false,
  layer: -1,
  properties: {},
  tileZoom: 10,
  ...extra,
});
const line = (from: number, to: number, y = 0): Point[] => [
  [from, y],
  [to, y],
];
/** A mountain of 1500 m between x = 0 and x = 10 km, whose foot is at 500 m. */
const mountain = (x: number) => 500 + Math.max(0, Math.min(x, 10_000 - x)) * 0.2;
const isCoarse = ({ tileZoom }: TunnelPiece) => tileZoom < 14;
const build = (pieces: TunnelPiece[], ground = mountain) => finish(tunnelSteps(finish(joinCoarse(pieces, isCoarse, tileM)), ground));
const lengthOf = ({ stations }: { stations: { at: number }[] }) => stations[stations.length - 1].at;

describe("tunnels of coarse tiles", () => {
  it("are one across the edge of two tiles, whose ends differ a little", () => {
    const tunnels = build([piece(line(0, 4000), { cut: [false, true] }), piece(line(4005, 10_000, 12), { cut: [true, false] })]);
    expect(tunnels).toHaveLength(1);
    expect(lengthOf(tunnels[0])).toBeGreaterThan(9900);
    for (const { base } of tunnels[0].stations) expect(base).toBeCloseTo(500, 0);
    expect(tunnels[0].portals).toEqual([]);
  });

  it("are one also where they run nearly along that edge, each with its own tube", () => {
    // 60 m apart are 6 units: along the edge, not across it.
    const tunnels = build(
      [0, 200].flatMap((y) => [piece(line(0, 4000, y), { cut: [false, true] }), piece([[4060, y + 4], [10_000, y + 20]], { cut: [true, false] })]), // prettier-ignore
    );
    expect(tunnels.map((t) => Math.round(lengthOf(t) / 100))).toEqual([100, 100]);
    for (const { stations } of tunnels) for (const { base } of stations) expect(base).toBeCloseTo(500, 0);
  });

  it("keep the two tubes of a motorway apart, a few units beside each other", () => {
    const tunnels = build([piece(line(0, 10_000)), piece(line(10_000, 0, 20))]);
    expect(tunnels.map(lengthOf)).toEqual([10_000, 10_000]);
    for (const { stations } of tunnels) for (const { base } of stations) expect(base).toBeCloseTo(500, 0);
  });

  it("stay deep where a short part between two is not marked, and draw nothing there", () => {
    const tunnels = build([piece(line(0, 4000)), piece(line(4300, 10_000))]);
    expect(tunnels).toHaveLength(2);
    for (const { stations } of tunnels) for (const { base } of stations) expect(base).toBeCloseTo(500, 0);
    // From zoom 12 on all are marked: a gap is one.
    const apart = build([piece(line(0, 4000), { tileZoom: 12 }), piece(line(4300, 10_000), { tileZoom: 12 })]);
    expect(Math.max(...apart.flatMap(({ stations }) => stations.map(({ base }) => base)))).toBeGreaterThan(1200);
  });

  it("are as deep at a fork as the one that goes on", () => {
    const side = piece([
      [5000, 5],
      [5000, 3000],
    ]);
    const tunnels = build([piece(line(0, 10_000)), side], (x, y = 0) => (y >= 3000 ? 500 : mountain(x)));
    expect(tunnels).toHaveLength(3);
    for (const { stations } of tunnels) for (const { base } of stations) expect(base).toBeLessThan(510);
  });

  it("go on from a fine tile into a coarse one", () => {
    const tunnels = build([piece(line(0, 4000), { tileZoom: 14, cut: [false, true] }), piece(line(4006, 10_000), { cut: [true, false] })]);
    expect(tunnels).toHaveLength(1);
    // Where the coarse tile has none beyond it goes on level.
    const [alone] = build([piece(line(0, 4000), { tileZoom: 14, cut: [false, true] })]);
    expect(alone.open).toEqual([false, true]);
    expect(alone.stations[alone.stations.length - 1].base).toBeCloseTo(500, 0);
  });
});

describe("bridges without decks", () => {
  /** A valley 200 m deep between x = 0 and x = 800. */
  const valley = (x: number) => 900 - Math.max(0, Math.min(x, 800 - x)) * 0.5;
  const bridge = (points: Point[], extra: Partial<BridgePiece> = {}): BridgePiece => ({ points, kind: "motorway", properties: {}, tileZoom: 12, ...extra });
  const lines = (pieces: BridgePiece[], ground: (x: number) => number, known: (x: number) => number | undefined = () => undefined) =>
    finish(bridgeLineSteps(pieces, ground, (_, x) => known(x), tileM));

  it("go straight from one side of the valley to the other", () => {
    const [found, ...others] = lines([bridge(line(0, 300), { cut: [false, true] }), bridge(line(300, 800), { cut: [true, false] })], valley);
    expect(others).toEqual([]);
    for (const { x, base, ground } of found.stations) {
      expect(base).toBeCloseTo(900, 0);
      expect(ground).toBeCloseTo(valley(x));
    }
  });

  it("lie above level ground, also a footbridge", () => {
    for (const kind of ["motorway", "path"] as const) {
      const [{ stations }] = lines([bridge(line(0, 800), { kind, tileZoom: 14 })], () => 100);
      expect(stations[0].base).toBe(100);
      expect(Math.max(...stations.map(({ base }) => base))).toBeCloseTo(107);
      for (const { base } of stations) expect(base).toBeGreaterThanOrEqual(100);
    }
  });

  it("begin at the height of the deck they go on from", () => {
    const [{ stations }] = lines([bridge(line(400, 800), { open: [true, false] })], valley, (x) => (x === 400 ? 920 : undefined));
    expect(stations[0].base).toBe(920);
    expect(stations[stations.length - 1].base).toBeCloseTo(900);
  });
});

describe("the layer of the bridges", () => {
  /** A degree is 111 km at the equator; the bridge lies in one tile of its zoom. */
  const [from, to] = [0.002, 0.008];
  const motorway = (z: number) => ({
    id: 1,
    properties: { type: "motorway", crossing: "bridge" },
    tile: { z, x: 2 ** (z - 1), y: 2 ** (z - 1) - 1 },
    geometry: { type: "LineString", coordinates: [from, (from + to) / 2, to].map((lng) => [lng, 0.002]) },
  });
  const build = (zoom: number, z: number) => {
    const map = {
      getZoom: () => zoom,
      getCenter: () => ({ lng: 0.005, lat: 0.002 }),
      getSource: () => ({}),
      getTerrain: () => ({ source: "dem", exaggeration: 1 }),
      terrain: {},
      areTilesLoaded: () => true,
      triggerRepaint: () => {},
      queryTerrainElevation: ({ lng }: { lng: number }) => (lng < from + 1e-6 || lng > to - 1e-6 ? 900 : 700),
      querySourceFeatures: (_: string, { filter, sourceLayer }: { filter: FilterSpecification; sourceLayer: string }) => {
        const feature = motorway(z);
        const isWanted = sourceLayer === "road" && featureFilter(filter, "filter").filter({ zoom: z } as never, { type: 2, ...feature } as never);
        return isWanted ? [feature] : [];
      },
    };
    const layer = new BridgeLayer({ id: "b", source: "mtk", sourceLayer: "road", tileZoom: 14, kinds: ["motorway"] });
    const gl = new Proxy({}, { get: () => () => ({}) }) as WebGL2RenderingContext;
    const inside = layer as unknown as {
      map: MaplibreMap;
      gl: WebGL2RenderingContext;
      rebuild: () => Generator;
      quads: number;
      ribbons: Ribbon[];
      courses: DeckCourse[];
    };
    Object.assign(inside, { map, gl });
    finish(inside.rebuild() as Steps<void>);
    return inside;
  };

  it("has decks from its zoom on, and before that only lines at the same height", () => {
    const [near, far] = [build(14, 14), build(13.9, 13)];
    expect(near.quads).toBeGreaterThan(0);
    expect(far.quads).toBe(0);
    const heightOf = ({ ribbons: [{ points }] }: typeof near) => points[points.length >> 1].base + points[points.length >> 1].offset;
    expect(far.ribbons).toHaveLength(1);
    expect(heightOf(far)).toBeCloseTo(900, 0);
    expect(Math.abs(heightOf(near) - heightOf(far))).toBeLessThan(1);
    // Nearer than it is, or the coarse terrain hides a low one.
    expect(far.ribbons[0].farther).toBeLessThan(0);
    expect(far.courses).toMatchObject([{ zoom: 13, half: 6 }]);
  });

  it("goes on with lines in the coarser tiles of the distance", () => {
    const { quads, ribbons } = build(15, 11);
    expect(quads).toBe(0);
    expect(ribbons).toHaveLength(1);
  });
});
