import { describe, expect, it } from "vitest";
import type { BridgeKind, Point, Road } from "../src/bridges/types";
import { VERTEX_FLOATS } from "../src/mesh";
import { buildTunnelMesh } from "../src/tunnels/mesh";
import { buildTunnels, RECESS_M } from "../src/tunnels/tunnels";
import { TUNNEL_KINDS, tunnelKindOf, type TunnelPiece } from "../src/tunnels/types";

const piece = (points: Point[], extra: Partial<TunnelPiece> = {}): TunnelPiece => ({
  points,
  kind: "motorway",
  ramp: false,
  layer: -1,
  properties: {},
  tileZoom: 14,
  ...extra,
});
const road = (points: Point[]): Road => ({ points, width: 12, family: "road" });
const ROADS = [
  road([
    [-300, 0],
    [0, 0],
  ]),
  road([
    [1000, 0],
    [1300, 0],
  ]),
];
/** A mountain between 0 and 1000, the road at 500 m on one side and at 520 m on the other. */
const mountain = (x: number) => (x <= 0 ? 500 : x >= 1000 ? 520 : 500 + 0.02 * x + Math.min(x, 1000 - x) * 0.6);

describe("buildTunnels", () => {
  it("runs straight through a mountain from portal to portal", () => {
    const halves = [
      piece([
        [0, 0],
        [400, 0],
      ]),
      piece([
        [1000, 0],
        [400, 0],
      ]),
    ];
    const [tunnel, ...others] = buildTunnels(halves, mountain, undefined, ROADS);
    expect(others).toHaveLength(0);
    for (const s of tunnel.stations) expect(s.base).toBeCloseTo(500 + 0.02 * s.x, 0);
    expect(tunnel.portals).toHaveLength(2);
    expect(tunnel.settled).toBe(true);
    expect(tunnel.open).toEqual([false, false]);
    for (const s of tunnel.stations) expect(s.ground).toBe(mountain(s.x));
  });

  it("goes on below a tile that has not loaded to where it comes into view again", () => {
    // Twin tubes in a bend to the left, without the tile from 400 to 600.
    const at = (radius: number, x: number): Point => [radius * Math.sin(x / 2000), 2000 - radius * Math.cos(x / 2000)];
    const tube = (radius: number, from: number, to: number, open: [boolean, boolean]) =>
      piece(
        Array.from({ length: 11 }, (_, i) => at(radius, from + ((to - from) * i) / 10)),
        { open },
      );
    const tubes = [2000, 1980].flatMap((radius) => [tube(radius, 0, 400, [false, true]), tube(radius, 600, 1000, [true, false])]);
    const tunnels = buildTunnels(tubes, (x) => mountain(x));
    expect(tunnels).toHaveLength(2);
    for (const [i, radius] of [2000, 1980].entries()) {
      expect(tunnels[i].open).toEqual([false, false]);
      for (const { x, y } of tunnels[i].stations) expect(Math.abs(Math.hypot(x, 2000 - y) - radius)).toBeLessThan(1);
    }
    // Not to one that goes elsewhere.
    const other = piece([[600, 300], [600, 900]], { open: [true, false] }); // prettier-ignore
    expect(buildTunnels([tubes[0], other], (x) => mountain(x)).map(({ open }) => open)).toContainEqual([false, true]);
  });

  it("joins a crossover to both tubes, also where one of them goes on out of view beside it", () => {
    const rail = { kind: "railway" as const };
    const tubes = [
      piece([[0, 0], [600, 0]], { ...rail, open: [false, true] }), // prettier-ignore
      piece([[0, 20], [600, 20]], { ...rail, open: [false, true] }), // prettier-ignore
      piece([[400, 0], [500, 20]], { ...rail }), // prettier-ignore
    ];
    for (const { stations } of buildTunnels(tubes, mountain)) for (const s of stations) expect(s.base).toBeLessThan(521);
    // The crossover ends at the edge as well, right at the other tube.
    const atEdge = [...tubes.slice(0, 2), piece([[400, 0], [600, 19]], { ...rail, open: [false, true] })]; // prettier-ignore
    const tunnels = buildTunnels(atEdge, mountain);
    for (const { stations } of tunnels) for (const s of stations) expect(s.base).toBeLessThan(521);
    for (const y of [0, 20]) expect(tunnels.some(({ stations, open }) => stations.some((s, i) => s.x === 600 && s.y === y && open[i ? 1 : 0]))).toBe(true);
  });

  it("goes on where tiles of two zooms meet, also if it runs nearly along their edge", () => {
    const [fine, coarse] = [{ tileZoom: 15 }, { tileZoom: 14 }];
    const tubes = [0, 4].flatMap((y) => [
      piece([[0, y], [400, y + 12]], { ...fine, cut: [false, true] }), // prettier-ignore
      piece([[409, y + 12], [1000, y + 30]], { ...coarse, cut: [true, false] }), // prettier-ignore
    ]);
    const tunnels = buildTunnels(tubes, mountain);
    expect(tunnels).toHaveLength(2);
    for (const { stations } of tunnels) for (const s of stations) expect(s.base).toBeLessThan(521);
  });

  it("lies just below 0 while no heights have loaded, where MapLibre draws the terrain", () => {
    const [tunnel] = buildTunnels([piece([[0, 0], [1000, 0]])], () => undefined, undefined, ROADS); // prettier-ignore
    for (const { base } of tunnel.stations) {
      expect(base).toBeLessThan(0);
      expect(base).toBeGreaterThan(-20);
    }
  });

  it("has no portal where a street crosses above before the ground covers it", () => {
    const quay = piece([[0, 0], [1000, 0]]); // prettier-ignore
    const portals = (at: number) => buildTunnels([quay], mountain, undefined, [...ROADS, road([[at, -50], [at, 50]])])[0].portals; // prettier-ignore
    const [first] = buildTunnels([quay], mountain, undefined, ROADS)[0].portals;
    const { at: length } = first[first.length - 1];
    expect(portals(7)).toHaveLength(1);
    expect(portals(length + 3)).toHaveLength(2);
    // One that joins right at the mouth.
    expect(portals(1)).toHaveLength(2);
    // Hardly above the ground there: it ends below the street.
    const [short] = portals(length - 1);
    const { x, base, roof, at } = short[short.length - 1];
    expect(at).toBeLessThan(length - 1);
    expect(base + roof).toBeLessThan(mountain(x));
  });

  it("goes below the ground of a flat city, the deeper the lower its layer, without a portal", () => {
    const at = (layer: number) =>
      buildTunnels(
        [
          piece(
            [
              [0, 0],
              [1000, 0],
            ],
            { layer },
          ),
        ],
        () => 100,
        undefined,
        ROADS,
      )[0];
    const deepest = (layer: number) => Math.min(...at(layer).stations.map((s) => s.base));
    expect(deepest(-1)).toBeCloseTo(93);
    expect(deepest(-3)).toBeCloseTo(79);
    expect(at(-1).portals).toHaveLength(0);
    const { stations } = at(-3);
    for (let i = 1; i < stations.length; i++)
      expect(Math.abs(stations[i].base - stations[i - 1].base) / (stations[i].at - stations[i - 1].at)).toBeLessThan(0.081);
  });

  it("goes on level where its end is out of view, unless it is remembered", () => {
    const cut = piece(
      [
        [0, 0],
        [500, 0],
      ],
      { open: [false, true] },
    );
    const end = (recall?: () => number | undefined) => {
      const [tunnel] = buildTunnels([cut], mountain, recall, ROADS);
      return { height: tunnel.stations[tunnel.stations.length - 1].base, settled: tunnel.settled };
    };
    expect(end().height).toBeCloseTo(500);
    expect(end().settled).toBe(false);
    expect(buildTunnels([cut], mountain, undefined, ROADS)[0].open).toEqual([false, true]);
    expect(end(() => 510)).toEqual({ height: 510, settled: true });
  });

  it("takes the foot of the slope into the portal", () => {
    const rounded = (x: number) => mountain(x) + (x > -8 && x < 0 ? (x + 8) * 0.4 : x >= 0 && x < 500 ? 3.2 : 0);
    const [{ stations }] = buildTunnels(
      [
        piece([
          [0, 0],
          [1000, 0],
        ]),
      ],
      rounded,
      undefined,
      ROADS,
    );
    expect(stations[0].x).toBeCloseTo(-8);
    expect(stations[0].base).toBeCloseTo(500);
  });
});

describe("buildTunnels at bridges", () => {
  const tunnel = piece([
    [0, 0],
    [1000, 0],
  ]);
  const bridge = (from: number, to: number, kind: BridgeKind = "motorway") => ({
    points: [
      [from, 0],
      [to, 0],
    ] as Point[],
    kind,
  });
  /** A gorge in front of the mountain: its wall is steeper than any foot of a slope. */
  const gorge = (x: number) => (x < 0 ? 500 + Math.max(x, -40) * 2 : mountain(x));
  const portalsAt = (bridges: ReturnType<typeof bridge>[], ground = gorge, ways: Road[] = []) => {
    const [{ stations, portals }] = buildTunnels([tunnel], ground, undefined, ways, undefined, bridges);
    return { start: stations[0], portals };
  };

  it("has a portal right where the deck ends, at the height of the ground there", () => {
    const { start, portals } = portalsAt([bridge(-200, 0)]);
    expect(start).toMatchObject({ x: 0, base: 500 });
    expect(portals).toHaveLength(1);
    const [front, end] = portals[0];
    expect(front.x).toBeCloseTo(-RECESS_M);
    expect(front.base).toBe(500);
    expect(end).toMatchObject({ x: 0, base: 500 });
    expect(new Set(portals[0].map(({ roof }) => roof)).size).toBe(1);
  });

  it("has one at both ends of a tunnel between two bridges", () => {
    expect(portalsAt([bridge(-200, 0), bridge(1000, 1010)]).portals).toHaveLength(2);
  });

  it("keeps off a street that crosses above, also at a bridge", () => {
    const street = (at: number) => [road([[at, -50], [at, 50]])]; // prettier-ignore
    const [first] = portalsAt([bridge(-200, 0)], mountain).portals;
    const { at: length } = first[first.length - 1];
    expect(portalsAt([bridge(-200, 0)], mountain, street(7)).portals).toHaveLength(0);
    expect(portalsAt([bridge(-200, 0)], mountain, street(length + 9)).portals).toHaveLength(1);
    const [short] = portalsAt([bridge(-200, 0)], mountain, street(length - 1)).portals;
    expect(short[0]).toEqual(first[0]);
    const { x, base, roof } = short[short.length - 1];
    expect(base + roof).toBeLessThan(mountain(x));
  });

  it("has none where the ground does not cover the tunnel, and none at the bridge of another kind of way", () => {
    expect(portalsAt([bridge(-200, 0)], () => 100).portals).toHaveLength(0);
    expect(portalsAt([bridge(-200, 0, "railway")]).portals).toHaveLength(0);
  });

  it("has none at a junction of bridges, whose decks may be higher", () => {
    expect(portalsAt([bridge(-200, 200)]).portals).toHaveLength(0);
    expect(portalsAt([bridge(-200, 0), bridge(0, -100)]).portals).toHaveLength(0);
  });

  it("does not move out below the deck that comes over a short piece of ground", () => {
    const way = [
      road([
        [-20, 0],
        [0, 0],
      ]),
    ];
    expect(portalsAt([], gorge, way).start.x).toBeCloseTo(-12);
    expect(portalsAt([bridge(-200, -20)], gorge, way).start).toMatchObject({ x: 0, base: 500 });
    expect(portalsAt([bridge(-200, -20)], gorge, way).portals).toHaveLength(1);
    // A bridge behind the mouth is another one.
    expect(portalsAt([bridge(20, 200)], gorge, way).start.x).toBeCloseTo(-12);
  });
});

describe("tunnels of paths and service roads", () => {
  const kinds = ["path", "steps", "service"] as const;
  const ways: Road[] = [
    { points: [ROADS[0].points[0], [0, 0]], width: 0, family: "path" },
    { points: [[1000, 0], ROADS[1].points[1]], width: 6, family: "road" },
  ];
  const line = (...points: Point[]) => piece(points, { kind: "path" });

  it.each(kinds)("a %s runs through a mountain like a road", (kind) => {
    const pieces = [
      piece(
        [
          [0, 0],
          [1000, 0],
        ],
        { kind },
      ),
    ];
    const [tunnel] = buildTunnels(pieces, mountain, undefined, ways);
    for (const s of tunnel.stations) expect(s.base).toBeCloseTo(500 + 0.02 * s.x, 0);
    expect(tunnel.portals).toHaveLength(2);
  });

  it.each(kinds)("a %s stays on the ground where nothing rises above it", (kind) => {
    const under = (ground: (x: number) => number) =>
      buildTunnels(
        [
          piece(
            [
              [0, 0],
              [40, 0],
            ],
            { kind },
          ),
        ],
        ground,
      );
    expect(under(() => 100)).toHaveLength(0);
    // A street that goes down, and a hump in the terrain.
    expect(under((x) => 100 - x * 0.3)).toHaveLength(0);
    expect(under((x) => 100 + (x > 10 && x < 30 ? 2 : 0))).toHaveLength(0);
    // The bank of a railway.
    expect(under((x) => 100 + (x > 10 && x < 30 ? 5 : 0))).toHaveLength(1);
  });

  it("begins at a bridge like a road's, but only where the terrain rises above it", () => {
    const bridge = (kind: BridgeKind) => ({ points: [[-200, 0], [0, 0]] as Point[], kind }); // prettier-ignore
    const portals = (ground: (x: number) => number, kind: BridgeKind) =>
      buildTunnels([line([0, 0], [1000, 0])], ground, undefined, [], undefined, [bridge(kind)]).flatMap(({ portals }) => portals).length;
    expect(portals(mountain, "path")).toBe(1);
    // It may go on as a road there, not as a track.
    expect(portals(mountain, "minor")).toBe(1);
    expect(portals(mountain, "railway")).toBe(0);
    expect(portals(() => 500, "path")).toBe(0);
  });

  it("leaves a network on the ground that is below a bank only here and there", () => {
    const network = [line([0, 0], [300, 0]), line([300, 0], [600, 0]), line([300, 0], [700, 200])];
    expect(buildTunnels(network, (x) => (x > 100 && x < 130 ? 105 : 100))).toHaveLength(0);
    expect(buildTunnels(network, (x) => (x > 100 && x < 500 ? 105 : 100))).toHaveLength(3);
  });

  it("does not take a road's tunnel along that stays where it is", () => {
    const [road, ...others] = buildTunnels(
      [
        piece([
          [0, 0],
          [100, 0],
        ]),
        piece(
          [
            [100, 0],
            [140, 0],
          ],
          { kind: "service" },
        ),
      ],
      () => 100,
    );
    expect(road.kind).toBe("motorway");
    expect(others).toHaveLength(0);
  });

  it("ends level at another tunnel, not on the mountain above", () => {
    const main: Point[] = [
      [500, -500],
      [500, 500],
    ];
    const gallery = line([0, 0], [500, 0]);
    const [{ stations, portals }] = buildTunnels([gallery], mountain, undefined, ways, () => [gallery.points, main]);
    expect(stations[stations.length - 1].base).toBeCloseTo(500);
    expect(portals).toHaveLength(1);
  });

  it("goes by its length where both ends are out of view", () => {
    const at = (length: number) => buildTunnels([{ ...line([0, 0], [length, 0]), open: [true, true] }], () => 100);
    expect(at(60)).toHaveLength(0);
    expect(at(400)).toHaveLength(1);
  });

  it("are none inside a building or between the places of a car park", () => {
    const kindOf = (properties: Record<string, unknown>) => tunnelKindOf(properties, TUNNEL_KINDS);
    expect(kindOf({ type: "path", subtype: "cycleway" })).toBe("path");
    expect(kindOf({ type: "steps", indoor: 1 })).toBeUndefined();
    expect(kindOf({ type: "service", service: "driveway" })).toBe("service");
    expect(kindOf({ type: "service", service: "parking_aisle" })).toBeUndefined();
    expect(kindOf({ type: "primary", indoor: 1 })).toBe("primary");
    expect(kindOf({ type: "primary", landmark: 1 })).toBeUndefined();
  });
});

describe("buildTunnelMesh", () => {
  const tunnels = buildTunnels(
    [
      piece([
        [0, 0],
        [1000, 0],
      ]),
    ],
    mountain,
    undefined,
    ROADS,
  );
  it("builds the portals", () => {
    const vertices = buildTunnelMesh(tunnels);
    expect(vertices.length).toBeGreaterThan(0);
    expect(vertices.length % VERTEX_FLOATS).toBe(0);
    expect(vertices.every(Number.isFinite)).toBe(true);
  });
});
