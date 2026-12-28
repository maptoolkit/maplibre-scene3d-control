import { describe, expect, it } from "vitest";
import { buildBridges, type Bridge } from "../src/bridges/network";
import type { BridgeKind, BridgePiece, Ground, Point, Road } from "../src/bridges/types";

const piece = (points: Point[], extra: Partial<BridgePiece> = {}): BridgePiece => ({ points, kind: "motorway", ...extra });
const way = (points: Point[], family: Road["family"] = "road"): Road => ({ points, width: family === "path" ? 0 : 11, family });
const flat = () => 0;
const line = (...points: Point[]) => points;
/** The deck of a bridge closest to a point. */
const deckAt = ({ stations }: Bridge, x: number, y: number) => {
  const s = stations.reduce((best, s) => (Math.hypot(s.x - x, s.y - y) < Math.hypot(best.x - x, best.y - y) ? s : best));
  return s.base + s.camber;
};
/** The steepest stretch of a bridge (m per m). */
const steepest = ({ stations }: Bridge) =>
  Math.max(...stations.slice(1).map((s, i) => Math.abs(s.base + s.camber - stations[i].base - stations[i].camber) / (s.at - stations[i].at)));

describe("the heights of bridges", () => {
  it("keep a path beside a road above a rise of the ground that is higher than the road's deck", () => {
    const rise: Ground = (x, y) => (x <= 0 || x >= 200 ? 100 : y > 5 && x > 90 && x < 110 ? 106 : 95);
    const along = (kind: BridgeKind, y: number): BridgePiece => ({ kind, points: [[0, y], [200, y]] }); // prettier-ignore
    const bridges = buildBridges([along("primary", 0), along("path", 7)], rise);
    const [road, path] = ["primary", "path"].map((kind) => bridges.find((b) => b.kind === kind)!);
    expect(path.carried).toBe(true);
    for (const s of path.stations.slice(1, -1)) expect(s.base + s.camber).toBeGreaterThan(s.ground);
    // The road lies on the terrain as it is, and beyond the rise the path is at its height.
    expect(path.stations[3].base).toBeCloseTo(road.stations[3].base);
  });

  it("do not lift each other for ever in a knot", () => {
    // Over the middle of a bridge, and with both ends joined to its ends.
    const bridges = buildBridges(
      [
        piece(
          [
            [0, 0],
            [60, 0],
          ],
          { layer: 1 },
        ),
        piece(
          [
            [30, -30],
            [30, 30],
          ],
          { layer: 2 },
        ),
        piece(
          [
            [0, 0],
            [30, -30],
          ],
          { kind: "trunk", layer: 1 },
        ),
        piece(
          [
            [60, 0],
            [30, 30],
          ],
          { kind: "trunk", layer: 1 },
        ),
      ],
      flat,
    );
    const top = Math.max(...bridges.flatMap(({ stations }) => stations.map((s) => s.base + s.camber)));
    expect(top).toBeLessThan(18);
  });

  it("join where a tile cuts a piece too short to be a bridge", () => {
    for (const order of [
      [0, 1, 2],
      [1, 2, 0],
      [2, 1, 0],
    ]) {
      const pieces = [
        piece([
          [0, 0],
          [100, 0],
        ]),
        piece([
          [100.5, 0],
          [101.7, 0],
        ]),
        piece([
          [101.7, 0],
          [200, 0],
        ]),
      ];
      expect(
        buildBridges(
          order.map((i) => pieces[i]),
          flat,
        ),
      ).toHaveLength(1);
    }
  });

  it("end at the edge of a gorge, not in the wall that the terrain model makes of it", () => {
    /** Level at 100 m, and from there 50 m down over 90 m to each side of the river. */
    const gorge = (x: number) => Math.min(100, Math.max(0, 50 + (Math.abs(x) - 100) * 0.55));
    const road = way([
      [100, 0],
      [500, 0],
    ]);
    const [bridge] = buildBridges(
      [
        piece([
          [-190, 0],
          [100, 0],
        ]),
      ],
      gorge,
      undefined,
      [road],
    );
    expect(bridge.approach[1]).toBeGreaterThan(80);
    expect(Math.min(...bridge.stations.map((s) => s.base))).toBeGreaterThan(95);
    // On a slope that goes on it stays at the foot.
    const slope = (x: number) => Math.max(0, 50 + (x - 100) * 0.55);
    expect(
      buildBridges(
        [
          piece([
            [-190, 0],
            [100, 0],
          ]),
        ],
        slope,
        undefined,
        [road],
      )[0].approach[1],
    ).toBeLessThan(60);
  });

  const deck = piece(
    [
      [0, 0],
      [600, 0],
    ],
    { kind: "trunk", layer: 1 },
  );
  /** 15 m deep below the deck. */
  const dip = (x: number) => (x <= 0 || x >= 600 ? 15 : Math.max(0, 15 - Math.min(x, 600 - x) * 0.3));

  it("leave a path that comes from under a road's deck down there", () => {
    const path = piece(
      [
        [300, 0],
        [340, 0],
      ],
      { kind: "path", layer: 1 },
    );
    const goesOn = [
      way(
        [
          [200, 60],
          [300, 0],
        ],
        "path",
      ),
      way(
        [
          [340, 0],
          [420, 60],
        ],
        "path",
      ),
    ];
    const below = buildBridges([deck, path], dip, undefined, goesOn).find(({ kind }) => kind === "path")!;
    expect(below.carried).toBe(false);
    expect(Math.max(...below.stations.map((s) => s.base + s.camber))).toBeLessThan(6);
    // One that leads nowhere else belongs to the deck.
    expect(buildBridges([deck, path], dip).find(({ kind }) => kind === "path")!.carried).toBe(true);
  });

  it("keep a path on the deck where a piece of it has no tag for its bridge", () => {
    const line = (from: number, to: number): Point[] => [
      [from, 6],
      [to, 6],
    ];
    // Nor has the road a layer there.
    const roads = [
      [0, 250, 1],
      [250, 340, 0],
      [340, 600, 1],
    ].map(([from, to, layer]) =>
      piece(
        [
          [from, 0],
          [to, 0],
        ],
        { kind: "trunk", layer },
      ),
    );
    const bridges = buildBridges(
      [...roads, piece(line(0, 280), { kind: "path", layer: 1 }), piece(line(310, 600), { kind: "path", layer: 1 })],
      dip,
      undefined,
      [way(line(280, 310), "path")],
    );
    const paths = bridges.filter(({ kind }) => kind === "path");
    const road = bridges.find(({ kind }) => kind === "trunk")!;
    for (const path of paths) {
      expect(steepest(path)).toBeLessThan(0.15);
      expect(Math.abs(deckAt(path, 295, 6) - deckAt(road, 295, 0))).toBeLessThan(0.6);
    }
  });

  it("lower a path only to the deck beside it, not to a remembered height far away", () => {
    // Up the wall of a gorge and out of view, while elsewhere a path starts on the deck of a road.
    const slope = (x: number, y: number) => (y < 500 ? 0 : Math.max(0, x) * 0.5);
    const long = piece(line([0, 1000], [100, 1000]), { kind: "path", layer: 1, open: [false, true] });
    const road = piece(line([0, 0], [100, 0]), { kind: "primary", layer: 1, meets: [6, 6] });
    const beside = piece(line([50, 3], [90, 6]), { kind: "path", layer: 1 });
    const bridges = buildBridges([long, road, beside], slope, () => 60);
    const path = bridges.find(({ kind, stations }) => kind === "path" && stations[0].y === 1000)!;
    expect(path.abutment[0]).toBe(true);
    expect(deckAt(path, 0, 1000)).toBe(0);
  });

  it("leave a path on the ground where another road's deck is above its end", () => {
    // Along a road's bridge, and past its end up to the bank, over which a second road passes.
    const ground = (x: number) => (x > 95 ? 5 : x < 5 ? 0 : -5);
    const road = piece(line([0, 0], [90, 0]), { kind: "primary", layer: 1, meets: [0, 0] });
    const above = piece(line([106, -40], [106, 40]), { kind: "motorway", layer: 1, meets: [9.4, 9.4] });
    const path = piece(
      [
        [0, 6],
        [90, 6],
        [104, 6],
      ],
      { kind: "path", layer: 1 },
    );
    const on = way(line([104, 6], [104.5, 6]), "path");
    const beside = buildBridges([road, above, path], ground, undefined, [on]).find(({ kind }) => kind === "path")!;
    expect(deckAt(beside, 104, 6)).toBeCloseTo(5, 0);
    expect(deckAt(beside, 40, 6)).toBeCloseTo(0, 0);
  });

  it("stack where a tile cuts the upper bridge right above the lower one", () => {
    const lower = piece(line([-100, 0], [100, 0]), { layer: 1 });
    const upper = [piece(line([0, -150], [0, 0]), { layer: 2, cut: [false, true] }), piece(line([0, 0], [0, 150]), { layer: 2, cut: [true, false] })];
    const bridges = buildBridges([lower, ...upper], flat);
    expect(bridges).toHaveLength(2);
    const [below, above] = [1, 2].map((layer) => bridges.find(({ stations }) => stations[0].layer === layer)!);
    expect(deckAt(above, 0, 0) - deckAt(below, 0, 0)).toBeGreaterThan(5);
    // A way that ends there joins it, whatever its layer.
    expect(buildBridges([lower, ...upper.map((p) => ({ ...p, cut: undefined }))], flat).length).toBeGreaterThan(2);
  });

  it("go straight on over a short stretch of ground between two bridges", () => {
    const cutting = (x: number) => (Math.abs(x) < 60 ? 0 : 10);
    const rails = [piece(line([-70, 0], [-5, 0]), { kind: "railway" }), piece(line([5, 0], [70, 0]), { kind: "railway" })];
    const bridges = buildBridges(rails, cutting, undefined, [way(line([-5, 0], [5, 0]), "track")]);
    expect(bridges).toHaveLength(2);
    for (const b of bridges) expect(steepest(b)).toBeLessThan(0.05);
    for (const b of bridges) expect(deckAt(b, 0, 0)).toBeGreaterThan(8);
  });

  it("keep a railway up that goes on through a building", () => {
    const over: Point[] = [[0, 0], [300, 0]]; // prettier-ignore
    const pieces = [piece(over, { kind: "light_rail", layer: 2 }), piece([[270, -60], [270, 60]], { layer: 1 })]; // prettier-ignore
    const inside: Road = { points: [[300, 0], [380, 0]], width: 0, family: "track" }; // prettier-ignore
    const end = (passages: Road[]) => {
      const rail = buildBridges(pieces, flat, undefined, [], undefined, undefined, passages).find(({ kind }) => kind === "light_rail")!;
      return deckAt(rail, 300, 0);
    };
    expect(end([])).toBeCloseTo(0);
    expect(end([inside])).toBeGreaterThan(5);
  });

  it("go up a stair tower flight by flight, where these lie above each other", () => {
    // As beside the Rio-Antirrio Bridge: the landings and flights of three layers in the same two places.
    const [a, b, c, d]: Point[] = [[0, 0], [3, 0], [3, 3], [0, 3]]; // prettier-ignore
    const flight = (points: Point[], layer: number) => piece(points, { kind: "steps", layer });
    const landing = (points: Point[], layer: number) => piece(points, { kind: "path", layer });
    const pieces = [
      flight([a, b], 1),
      landing([b, [4, 0], [4, 3], c], 1),
      flight([c, d], 1),
      landing([d, [-1, 3], [-1, 0], a], 2),
      flight([a, b], 2),
      landing([b, [4, 0], [4, 3], c], 2),
      flight([c, d], 2),
      piece([d, [0, 200]], { kind: "path", layer: 3, meets: [undefined, 9] }),
    ];
    const bridges = buildBridges(pieces, flat);
    const flights = bridges
      .filter(({ kind }) => kind === "steps")
      .map(({ stations: [s, ...rest] }) => [s, rest[rest.length - 1]].map(({ base, camber }) => base + camber));
    const heights = flights.map((ends) => ends.sort((p, q) => p - q)).sort(([p], [q]) => p - q);
    expect(heights).toHaveLength(4);
    expect(heights[0][0]).toBeCloseTo(0);
    // Each begins where the last one ended, and goes up.
    heights.forEach(([low, high], i) => {
      expect(high).toBeGreaterThan(low + 0.5);
      if (i) expect(low).toBeCloseTo(heights[i - 1][1], 1);
    });
  });

  it("keep a path up that leads into the upper floor of a building", () => {
    const stairs = piece(line([0, 0], [-16, 0]), { kind: "steps" });
    const path = piece(line([0, 0], [60, 0]), { kind: "path", layer: 2 });
    const corridor = (layer?: number): Road => ({
      ...way(line([60, 0], [80, 0]), "path"),
      look: { properties: { type: "path", subtype: "corridor", layer }, tileZoom: 15 },
    });
    const end = (layer?: number) =>
      deckAt(
        buildBridges([stairs, path], flat, undefined, [corridor(layer)]).find(({ kind }) => kind === "path")!,
        60,
        0,
      );
    expect(end(2)).toBeGreaterThan(3);
    expect(end()).toBeLessThan(1);
  });

  it("raise a road that ends out of view over the path below it", () => {
    const road = piece(
      [
        [0, 0],
        [120, 0],
      ],
      { kind: "trunk", layer: 2, open: [true, true] },
    );
    const path = piece(
      [
        [60, -100],
        [60, 100],
      ],
      { kind: "path", layer: 1 },
    );
    const bridges = buildBridges([road, path], flat);
    const [over, under] = (["trunk", "path"] as const).map((kind) => bridges.find((b) => b.kind === kind)!);
    expect(deckAt(over, 60, 0) - deckAt(under, 60, 0)).toBeGreaterThan(4.5);
  });

  it("keep tracks apart that a tile cuts side by side", () => {
    const track = (x: number, from: number, to: number) =>
      piece(
        [
          [x, from],
          [x, to],
        ],
        { kind: "light_rail", layer: 1 },
      );
    const bridges = buildBridges([track(0, 0, 60), track(1, 0, 60), track(0, -60, 0), track(1, -60, 0)], flat);
    expect(bridges.map(({ length }) => Math.round(length))).toEqual([120, 120]);
  });
});
