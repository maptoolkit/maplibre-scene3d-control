import { describe, expect, it } from "vitest";
import type { Point, Road } from "../src/bridges/types";
import { VERTEX_FLOATS } from "../src/mesh";
import { buildTunnelMesh } from "../src/tunnels/mesh";
import { buildTunnels } from "../src/tunnels/tunnels";
import type { TunnelPiece } from "../src/tunnels/types";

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
