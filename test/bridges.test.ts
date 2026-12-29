import { featureFilter } from "@maplibre/maplibre-gl-style-spec";
import { describe, expect, it } from "vitest";
import { clipLine } from "../src/MeshLayer";
import { BRIDGE_PARTS } from "../src/bridges/frames";
import { buildMesh, meshSteps } from "../src/bridges/mesh";
import { finish, VERTEX_FLOATS } from "../src/mesh";
import { shipRoom } from "../src/bridges/fairways";
import { bridgeSteps, buildBridges, Grid, rising } from "../src/bridges/network";
import { BRIDGE_PROFILES, bridgeFilter, deckFilter, hasDeck, kindOf, type BridgeKind, type BridgePiece, type Point, type Road } from "../src/bridges/types";

/** A valley across x: 100 m high on both sides, 60 m deep between x = 0 and 400. */
const valley = (x: number) => (x <= 0 || x >= 400 ? 100 : 100 - 60 * Math.sin((Math.PI * x) / 400));
const piece = (points: Point[], extra: Partial<BridgePiece> = {}): BridgePiece => ({ points, kind: "motorway", ...extra });

/** The vertices of a mesh as objects. */
function vertices(mesh: Float32Array) {
  return Array.from({ length: mesh.length / VERTEX_FLOATS }, (_, i) => {
    const [x, y, base, offset, nx, ny, nz, part] = mesh.subarray(i * VERTEX_FLOATS, (i + 1) * VERTEX_FLOATS);
    return { x, y, base, offset, z: base + offset, n: [nx, ny, nz], part: BRIDGE_PARTS[part] };
  });
}

describe("buildBridges", () => {
  it("spans the terrain between its two ends", () => {
    const [bridge, ...more] = buildBridges(
      [
        piece([
          [0, 0],
          [400, 0],
        ]),
      ],
      valley,
    );
    expect(more).toEqual([]);
    expect(bridge.abutment).toEqual([true, true]);
    for (const s of bridge.stations) expect(s.base).toBeCloseTo(100);
    expect(Math.min(...bridge.stations.map((s) => s.ground))).toBeCloseTo(40, 0);
  });

  it("joins pieces cut by tiles and tags, whatever their direction, without coming down between them", () => {
    const bridges = buildBridges(
      [
        piece([
          [0, 0],
          [150, 0],
        ]),
        piece([
          [300.6, 0],
          [150.4, 0.3],
        ]),
        piece([
          [300, 0],
          [400, 0],
        ]),
      ],
      valley,
    );
    expect(bridges).toHaveLength(1);
    expect(bridges[0].length).toBeCloseTo(400, 0);
    for (const s of bridges[0].stations) expect(s.base).toBeCloseTo(100);
  });

  it("holds a ramp at the height of the bridge it leaves", () => {
    const bridges = buildBridges(
      [
        piece([
          [0, 0],
          [400, 0],
        ]),
        piece(
          [
            [200, 0],
            [300, 60],
            [400, 100],
          ],
          { ramp: true },
        ),
      ],
      valley,
    );
    expect(bridges).toHaveLength(3);
    const ramp = bridges.find((b) => b.ramp)!;
    expect(ramp.abutment).toEqual([false, true]);
    expect(ramp.stations[0].base).toBeCloseTo(100);
  });

  it("stays level towards an end that has not loaded", () => {
    const [bridge] = buildBridges(
      [
        piece(
          [
            [0, 0],
            [200, 0],
          ],
          { open: [false, true] },
        ),
      ],
      valley,
    );
    expect(bridge.abutment).toEqual([true, false]);
    expect(bridge.stations[bridge.stations.length - 1].base).toBeCloseTo(100);
  });

  it("goes over a hill between its ends instead of through it", () => {
    const hill = (x: number) => (Math.abs(x - 50) < 20 ? 10 : 0);
    const [bridge] = buildBridges(
      [
        piece([
          [0, 0],
          [100, 0],
        ]),
      ],
      hill,
    );
    for (const s of bridge.stations.slice(1, -1)) expect(s.base).toBeGreaterThan(s.ground);
  });

  it("rises over a road on flat ground no steeper than its grade, and stays all but level over water", () => {
    const over = (...points: Point[]) =>
      buildBridges(
        [
          piece([
            [0, 0],
            [100, 0],
          ]),
        ],
        () => 0,
        undefined,
        [{ points, width: 11, family: "road" }],
      )[0].stations;
    const highest = (of: ReturnType<typeof over>) => Math.max(...of.map((s) => s.camber));
    const stations = over([50, -80], [50, 80]);
    expect(highest(stations)).toBeGreaterThan(1);
    expect(highest(over([150, -80], [150, 80]))).toBeLessThan(0.5);
    for (let i = 1; i < stations.length; i++)
      expect(Math.abs(stations[i].camber - stations[i - 1].camber) / (stations[i].at - stations[i - 1].at)).toBeLessThan(0.041);
  });

  it("does not let a ramp down to the ground bend the bridge it leaves", () => {
    const bridges = buildBridges(
      [
        piece([
          [0, 0],
          [400, 0],
        ]),
        piece(
          [
            [200, 0],
            [260, 40],
            [300, 150],
          ],
          { ramp: true },
        ),
      ],
      (x, y) => (y > 100 ? 40 : valley(x)),
    );
    for (const b of bridges.filter((b) => !b.ramp)) for (const s of b.stations) expect(s.base).toBeCloseTo(100, 0);
  });

  it("keeps a ramp on the surface of the bridge until the decks part", () => {
    const bridges = buildBridges(
      [
        piece([
          [0, 0],
          [400, 0],
        ]),
        piece(
          [
            [100, 0],
            [200, 8],
            [300, 80],
          ],
          { ramp: true },
        ),
      ],
      (x, y) => (y > 60 ? 45 : valley(x)),
    );
    const ramp = bridges.find((b) => b.ramp)!;
    for (const s of ramp.stations.filter((s) => s.y < 8)) expect(s.base).toBeCloseTo(100, 0);
    expect(ramp.stations[ramp.stations.length - 1].base).toBeCloseTo(45);
  });

  it("puts a bridge of a higher layer over the one it crosses", () => {
    const flat = () => 0;
    const bridges = buildBridges(
      [
        piece(
          [
            [0, 0],
            [200, 0],
          ],
          { layer: 1 },
        ),
        piece(
          [
            [100, -150],
            [100, 150],
          ],
          { layer: 2 },
        ),
      ],
      flat,
    );
    const [lower, upper] = [bridges.find((b) => b.length < 250)!, bridges.find((b) => b.length > 250)!];
    const middle = (b: typeof lower) => b.stations.reduce((best, s) => (Math.hypot(s.x - 100, s.y) < Math.hypot(best.x - 100, best.y) ? s : best));
    expect(middle(upper).base - middle(lower).base).toBeGreaterThan(6);
  });

  it("lets a ramp part early from the bridge it follows rather than drop steeply at its end", () => {
    const ramp = buildBridges(
      [
        piece([
          [0, 0],
          [600, 0],
        ]),
        piece(
          [
            [100, 0],
            [340, 7],
            [400, 40],
          ],
          { ramp: true },
        ),
      ],
      (x, y) => (y > 30 ? 90 : x <= 0 || x >= 600 ? 100 : 60),
    ).find((b) => b.ramp)!;
    for (const [i, s] of ramp.stations.entries())
      if (i) expect(Math.abs(s.base - ramp.stations[i - 1].base) / (s.at - ramp.stations[i - 1].at)).toBeLessThan(0.065);
  });

  it("hangs a bridge that runs along under another one below its deck", () => {
    const line = (y: number): Point[] => [
      [0, y],
      [400, y],
    ];
    const bridges = buildBridges([piece(line(0), { kind: "light_rail", layer: 1 }), piece(line(1), { kind: "motorway", layer: 2 })], valley);
    const [metro, road] = (["light_rail", "motorway"] as const).map((kind) => bridges.find((b) => b.kind === kind)!);
    road.stations.forEach((s, i) => expect(s.base - metro.stations[i].base).toBeCloseTo(6));
  });

  it("does not join a track and a road that end side by side", () => {
    const bridges = buildBridges(
      [
        piece([
          [0, 0],
          [200, 0],
        ]),
        piece(
          [
            [200, 1],
            [400, 1],
          ],
          { kind: "railway" },
        ),
      ],
      valley,
    );
    expect(bridges.map((b) => b.abutment)).toEqual([
      [true, true],
      [true, true],
    ]);
  });

  it("gives bridges that meet at their end an end of their own where a road on the ground goes on", () => {
    const pieces = [
      piece([
        [0, 0],
        [200, 0],
      ]),
      piece([
        [200, 0],
        [60, 140],
      ]),
    ];
    const way: Road = {
      points: [
        [200, 0],
        [400, 0],
      ],
      width: 6,
      family: "road",
    };
    const ends = (ways: Road[]) => buildBridges(pieces, valley, undefined, ways).flatMap((b) => b.abutment);
    expect(ends([]).filter(Boolean)).toHaveLength(2);
    expect(ends([way]).filter(Boolean)).toHaveLength(4);
  });

  it("takes a remembered height where a line is cut, and tells when it had to guess", () => {
    const cut = [
      piece(
        [
          [0, 0],
          [200, 0],
        ],
        { open: [false, true] },
      ),
    ];
    expect(buildBridges(cut, valley)[0].settled).toBe(false);
    const [bridge] = buildBridges(cut, valley, () => 110);
    expect(bridge.settled).toBe(true);
    expect(bridge.stations[bridge.stations.length - 1].base).toBeCloseTo(110);
  });

  describe("on flat ground", () => {
    const heights = (bridge: { stations: { base: number; camber: number }[] }) => bridge.stations.map((s) => s.base + s.camber);

    it("keeps a bridge whose ends are both out of view clear of the water, all along", () => {
      const cut = piece(
        [
          [0, 0],
          [3000, 0],
        ],
        { open: [true, true] },
      );
      const [bridge] = buildBridges([cut], () => 0);
      expect(Math.min(...heights(bridge))).toBeGreaterThan(5);
      expect(Math.max(...heights(bridge)) - Math.min(...heights(bridge))).toBeLessThan(0.5);
    });

    it("tells a height that is only a guess, which no arches go with", () => {
      const line = (extra: Partial<BridgePiece>) => [
        piece(
          [
            [0, 0],
            [200, 0],
          ],
          { kind: "railway", ...extra },
        ),
      ];
      expect(buildBridges(line({ open: [true, true] }), () => 0)[0].assumed).toBe(true);
      expect(buildBridges(line({ open: [false, true] }), valley)[0].assumed).toBe(false);
    });

    it("hangs the lower deck of such a bridge above the water too", () => {
      const cut = (y: number, extra: Partial<BridgePiece>) =>
        piece(
          [
            [0, y],
            [3000, y],
          ],
          { open: [true, true], ...extra },
        );
      const bridges = buildBridges([cut(0, { kind: "railway", layer: 1 }), cut(1, { layer: 4 })], () => 0);
      for (const bridge of bridges) expect(Math.min(...heights(bridge))).toBeGreaterThan(3);
    });

    it("rises over a road where the bridge forks, and comes down to its ends gently", () => {
      const bridges = buildBridges(
        [
          piece([
            [0, 0],
            [500, 0],
          ]),
          piece([
            [500, 0],
            [1000, 60],
          ]),
          piece([
            [500, 0],
            [1000, -60],
          ]),
        ],
        () => 0,
        undefined,
        [
          {
            points: [
              [450, -80],
              [450, 80],
            ],
            width: 11,
            family: "road",
          },
        ],
      );
      const near = bridges.flatMap((b) => b.stations.filter((s) => Math.hypot(s.x - 450, s.y) < 15).map((s) => s.base + s.camber));
      expect(Math.max(...near)).toBeGreaterThan(4);
      for (const b of bridges)
        heights(b).forEach((h, i, all) => {
          if (i) expect(Math.abs(h - all[i - 1]) / (b.stations[i].at - b.stations[i - 1].at)).toBeLessThan(0.065);
        });
    });

    it("does not stack tracks that meet at a switch, whatever layers they carry", () => {
      const tracks = [
        piece(
          [
            [0, 0],
            [600, 0],
          ],
          { kind: "railway", layer: 1, open: [true, true] },
        ),
        // Leaves the first at x = 200 and crosses the third.
        piece(
          [
            [200, 0],
            [400, 12],
          ],
          { kind: "railway", layer: 3 },
        ),
        piece(
          [
            [0, 8],
            [600, 8],
          ],
          { kind: "railway", layer: 2, open: [true, true] },
        ),
        piece(
          [
            [400, 12],
            [440, 8],
          ],
          { kind: "railway", layer: 3 },
        ),
      ];
      for (const bridge of buildBridges(tracks, () => 0)) expect(Math.max(...heights(bridge))).toBeLessThan(11);
    });

    it("raises a bridge for a crossing only near it", () => {
      const bridges = buildBridges(
        [
          piece(
            [
              [0, 0],
              [4000, 0],
            ],
            { layer: 2, open: [true, true] },
          ),
          piece(
            [
              [500, -300],
              [500, 300],
            ],
            { layer: 1, open: [true, true] },
          ),
        ],
        () => 0,
      );
      const long = bridges.find((b) => b.length > 1000)!;
      const at = (x: number) => heights(long)[long.stations.findIndex((s) => Math.abs(s.x - x) < 15)];
      expect(at(500) - at(3500)).toBeGreaterThan(1);
      expect(Math.abs(at(2000) - at(3500))).toBeLessThan(1);
    });
  });

  describe("over water with ships", () => {
    /** A river 300 m wide, 8 m below its banks, between x = 100 and 400. */
    const banks = (x: number) => (x < 90 || x > 410 ? 108 : 100);
    const river = ([x]: Point) => x > 100 && x < 400;
    const build = (from: number, to: number, extra: Partial<BridgePiece> = {}, water = river) =>
      buildBridges(
        [
          piece(
            [
              [from, 0],
              [to, 0],
            ],
            extra,
          ),
        ],
        banks,
        undefined,
        [],
        water,
      )[0];
    const at = (bridge: ReturnType<typeof build>, x: number) => {
      const s = bridge.stations.reduce((a, b) => (Math.abs(b.x - x) < Math.abs(a.x - x) ? b : a));
      return s.base + s.camber;
    };

    it("leaves room for them, whatever the kind of bridge, and starts at its banks", () => {
      for (const kind of ["motorway", "primary", "light_rail"] as const) {
        const bridge = build(0, 500, { kind });
        for (const x of [150, 250, 350]) expect(at(bridge, x)).toBeCloseTo(111, 1);
        expect(at(bridge, 0)).toBeCloseTo(108);
        expect(at(bridge, 500)).toBeCloseTo(108);
      }
      expect(
        at(
          build(0, 500, {}, () => false),
          250,
        ),
      ).toBeLessThan(109);
    });

    it("has the same height there when only a part has loaded", () => {
      for (const [from, to] of [
        [0, 300],
        [200, 500],
        [200, 300],
      ])
        expect(at(build(from, to, { open: [from > 0, to < 500] }), 250)).toBeCloseTo(111, 1);
    });

    it("climbs no steeper than its kind allows", () => {
      const { stations } = build(80, 420, { kind: "railway" });
      const highest = Math.max(...stations.map((s) => s.base + s.camber));
      expect(highest).toBeGreaterThan(110);
      expect(highest).toBeLessThan(108 + 0.015 * 170 + 0.1);
    });

    it("stays low over narrow water, and measures it beyond a junction in the middle", () => {
      const line = Array.from({ length: 41 }, (_, i) => ({ x: i * 10, y: 0, at: i * 10 }));
      expect(shipRoom(line, [false, false], ([x]) => x > 100 && x < 170)).toBeUndefined();
      expect(shipRoom(line, [false, false], ([x]) => x > 100 && x < 220)?.[16]).toBeCloseTo(6.5, 0);
      // The deck ends in the middle of the river: another one goes on there.
      expect(shipRoom(line, [false, false], ([x]) => x > 340 && x < 640)?.[40]).toBe(11);
    });
  });

  it("copes with terrain that has not loaded", () => {
    const [bridge] = buildBridges(
      [
        piece([
          [0, 0],
          [200, 0],
        ]),
      ],
      (x) => (x < 100 ? 50 : undefined),
    );
    for (const s of bridge.stations) expect(s.base).toBeGreaterThanOrEqual(50);
    expect(bridge.settled).toBe(false);
    expect(
      buildBridges(
        [
          piece([
            [0, 0],
            [200, 0],
          ]),
        ],
        () => undefined,
      )[0].stations.every((s) => Number.isFinite(s.base) && Number.isFinite(s.ground)),
    ).toBe(true);
  });
});

describe("buildMesh", () => {
  it("gives finite vertices with unit normals and the deck facing up", () => {
    for (const kind of ["motorway", "railway"] as const) {
      const all = vertices(
        buildMesh(
          buildBridges(
            [
              piece(
                [
                  [0, 0],
                  [200, 30],
                  [400, 0],
                ],
                { kind },
              ),
            ],
            valley,
          ),
        ),
      );
      expect(all.length).toBeGreaterThan(0);
      for (const v of all) {
        expect(Number.isFinite(v.z)).toBe(true);
        expect(Math.hypot(...v.n)).toBeCloseTo(1, 3);
      }
      for (const v of all.filter((v) => v.part === (kind === "motorway" ? "motorway" : "ballast"))) expect(v.n[2]).toBeGreaterThan(0.9);
    }
  });

  it("puts piers on the ground of the valley", () => {
    const all = vertices(
      buildMesh(
        buildBridges(
          [
            piece([
              [0, 0],
              [400, 0],
            ]),
          ],
          valley,
        ),
      ),
    );
    expect(Math.min(...all.map((v) => v.z))).toBeLessThan(45);
  });

  it("keeps the piers off a road under the bridge", () => {
    const bridges = buildBridges(
      [
        piece([
          [0, 0],
          [400, 0],
        ]),
      ],
      valley,
    );
    /** Where along the bridge something stands on the ground between its abutments. */
    const feet = (mesh: Float32Array) => vertices(mesh).flatMap((v) => (v.offset < -3.5 && v.x > 20 && v.x < 380 ? [v.x] : []));
    const middle = feet(buildMesh(bridges)).reduce((best, x) => (Math.abs(x - 200) < Math.abs(best - 200) ? x : best));
    const road = {
      points: [
        [middle, -100],
        [middle, 100],
      ] as Point[],
      width: 12,
    };
    const moved = feet(buildMesh(bridges, [road]));
    expect(moved.length).toBe(feet(buildMesh(bridges)).length);
    for (const x of moved) expect(Math.abs(x - middle)).toBeGreaterThan(6);
  });

  it("lays tram tracks on the deck of the road they share, and builds a bridge for those on their own", () => {
    const line = (y: number): Point[] => [
      [0, y],
      [400, y],
    ];
    const build = (road: number) => buildBridges([piece(line(road), { kind: "primary" }), piece(line(2), { kind: "tram" })], valley);
    const [shared, alone] = [build(0), build(30)];
    const tram = shared.find((b) => b.kind === "tram")!;
    expect(tram.carried).toBe(true);
    // No deck of its own: only the style's line on that of the road.
    const ballast = (half: number) =>
      vertices(buildMesh(shared, [], ({ kind }) => (kind === "primary" ? { half, index: 0 } : undefined))).filter(({ part }) => part === "ballast");
    expect(ballast(5)).toHaveLength(0);
    // Zoomed in, the style draws the road too narrow for them.
    expect(ballast(2).length).toBeGreaterThan(0);
    expect(alone.find((b) => b.kind === "tram")!.carried).toBe(false);
  });

  it("keeps a path beside a road bridge at the height of its deck, without piers", () => {
    const line = (y: number): Point[] => [
      [0, y],
      [400, y],
    ];
    const bridges = buildBridges([piece(line(0), { kind: "primary" }), piece(line(8), { kind: "path" })], valley);
    const [road, path] = (["primary", "path"] as const).map((kind) => bridges.find((b) => b.kind === kind)!);
    expect(path.carried).toBe(true);
    // Where the two overlap the path wins, rather than flicker with the road.
    const top = (bridge: typeof road, part: string) => Math.max(...vertices(buildMesh([bridge])).flatMap((v) => (v.part === part ? [v.offset] : [])));
    expect(top(path, "path")).toBeGreaterThan(top(road, "motorway") + 0.1);
    path.stations.forEach((s, i) => expect(s.base + s.camber).toBeCloseTo(road.stations[i].base + road.stations[i].camber));
    expect(Math.min(...vertices(buildMesh([path])).map((v) => v.offset))).toBeGreaterThan(-3);
  });

  it("lifts a footbridge over flat ground by the stairs that lead up to it", () => {
    const line = (from: number, to: number): Point[] => [
      [from, 0],
      [to, 0],
    ];
    const bridges = buildBridges(
      [piece(line(0, 40), { kind: "path" }), piece(line(-12, 0), { kind: "steps" }), piece(line(40, 52), { kind: "steps" })],
      () => 0,
    );
    const path = bridges.find((b) => b.kind === "path")!;
    for (const s of path.stations) expect(s.base).toBeCloseTo(4.5);
    for (const b of bridges.filter((b) => b.kind === "steps")) expect(b.stations.map((s) => s.base).sort((p, q) => p - q)[0]).toBe(0);
  });

  describe("stairs in several flights", () => {
    /** Ways one behind the other along x, each as long as told. */
    const row = (...ways: [kind: "path" | "steps", length: number][]) => {
      let x = 0;
      return ways.map(([kind, length]) =>
        piece(
          [
            [x, 0],
            [(x += length), 0],
          ],
          { kind },
        ),
      );
    };
    const spans = (bridges: ReturnType<typeof buildBridges>) =>
      bridges
        .map(({ kind, stations }) => ({ kind, from: stations[0], to: stations[stations.length - 1] }))
        .sort((a, b) => Math.min(a.from.x, a.to.x) - Math.min(b.from.x, b.to.x));
    const flight: ["path" | "steps", number][] = [
      ["steps", 1.4],
      ["path", 0.7],
      ["steps", 1.5],
      ["path", 0.8],
      ["steps", 1.4],
      ["path", 0.9],
      ["steps", 1.6],
      ["path", 0.7],
      ["steps", 1.5],
      ["path", 0.8],
      ["steps", 1.8],
    ];

    it("joins flights and landings shorter than a node to one stair on each side", () => {
      const all = row(["path", 0.9], ...flight, ["path", 11.7], ...[...flight].reverse());
      const parts = spans(buildBridges(all, () => 0));
      expect(parts.map(({ kind }) => kind)).toEqual(["steps", "path", "steps"]);
      // Nothing is missing: each begins where the one before it ends, at the same height.
      const ends = parts.map(({ from, to }) => (from.x < to.x ? [from, to] : [to, from]));
      expect(ends[0][0].x).toBeCloseTo(0);
      for (const i of [1, 2]) {
        expect(ends[i][0].x).toBeCloseTo(ends[i - 1][1].x);
        expect(ends[i][0].base).toBeCloseTo(ends[i - 1][1].base, 1);
      }
      expect(ends[2][1].x).toBeCloseTo(all[all.length - 1].points[1][0]);
      expect(ends[1][0].base).toBeCloseTo(4.5, 1);
    });

    it("is level on its landings", () => {
      const [stairs] = buildBridges(row(["steps", 4], ["path", 2], ["steps", 4], ["path", 20], ["steps", 8]), () => 0).filter(({ kind }) => kind === "steps");
      const at = (x: number) => stairs.stations.find((s) => Math.abs(s.x - x) < 0.01)!.base;
      expect(at(4)).toBeCloseTo(at(6));
      expect(at(4)).toBeCloseTo(at(10) / 2);
    });

    it("keeps the top of a small bridge, however short, and does not take it for a landing", () => {
      const bridges = buildBridges(row(["steps", 3], ["path", 1.3], ["steps", 3]), () => 0);
      const top = bridges.find(({ kind }) => kind === "path")!;
      expect(bridges).toHaveLength(3);
      for (const s of top.stations) expect(s.base).toBeCloseTo(1.5, 1);
    });

    it("does not rise steeper than the way down on the other side allows", () => {
      const bridges = buildBridges(row(["steps", 8], ["path", 2]), () => 0);
      for (const { stations } of bridges)
        for (let i = 1; i < stations.length; i++)
          expect(Math.abs(stations[i].base - stations[i - 1].base)).toBeLessThan(0.3 * (stations[i].at - stations[i - 1].at) + 0.01);
    });

    it("leads a short path at the side of the deck into a building, not steeply down", () => {
      const stub: Point[] = [
        [20, 0],
        [20, 2],
      ];
      const bridges = buildBridges([...row(["steps", 10], ["path", 20], ["steps", 10]), piece(stub, { kind: "path" })], () => 0);
      const side = bridges.find(({ stations }) => stations.some((s) => s.y > 1))!;
      expect(side.abutment).toEqual([false, false]);
      for (const s of side.stations) expect(s.base).toBeCloseTo(4.5, 1);
    });

    it("has no pier in the water where a flight meets a short deck", () => {
      const bridges = buildBridges(row(["steps", 12], ["path", 12], ["steps", 12]), () => 0);
      const lowest = (isWater: () => boolean) =>
        Math.min(...vertices(finish(meshSteps(bridges, [], undefined, undefined, isWater))).flatMap((v) => (v.x > 8 && v.x < 28 ? [v.z] : [])));
      expect(lowest(() => false)).toBeLessThan(0);
      expect(lowest(() => true)).toBeGreaterThan(1);
    });
  });

  it("makes a road's deck as wide as the style draws the road, and tells how it grows", () => {
    const bridges = buildBridges(
      [
        piece([
          [0, 0],
          [400, 0],
        ]),
      ],
      valley,
    );
    const mesh = buildMesh(bridges, [], () => ({ half: 3, index: 2 }));
    const all = vertices(mesh);
    const surface = all.filter(({ part }) => part === "motorway");
    expect(new Set(surface.map(({ y }) => Math.round(Math.abs(y) * 100) / 100))).toEqual(new Set([3]));
    expect(Math.max(...all.map(({ y }) => y))).toBeCloseTo(3.4); // and the parapet
    all.forEach(({ y }, i) => {
      const [growX, growY, width] = mesh.subarray(i * VERTEX_FLOATS + 8, (i + 1) * VERTEX_FLOATS);
      expect(width).toBe(2);
      expect(growX).toBeCloseTo(0);
      expect(growY).toBeCloseTo(Math.max(-1, Math.min(1, y / 3)));
    });
  });

  it("leaves out the parapets between two tracks side by side", () => {
    const track = (y: number) =>
      piece(
        [
          [0, y],
          [400, y],
        ],
        { kind: "railway" },
      );
    const tops = (pieces: BridgePiece[]) => vertices(buildMesh(buildBridges(pieces, valley))).filter((v) => v.offset > 0.7);
    const sides = new Set(tops([track(0), track(4)]).map((v) => Math.round(v.y)));
    expect(sides).toEqual(new Set([-3, 7]));
    expect(new Set(tops([track(0)]).map((v) => Math.round(v.y)))).toEqual(new Set([-3, 3]));
  });

  it("keeps the parapet where a branch begins on the deck, and where a way ends at it", () => {
    const along = (points: Point[], extra: Partial<BridgePiece> = {}) => piece(points, { kind: "railway", ...extra });
    const track = along([[0, 0], [400, 0]]); // prettier-ignore
    const branch = along([[150, 0], [230, 4], [310, 14], [400, 30]]); // prettier-ignore
    const path = piece([[60, -20], [60, 0]], { kind: "path" }); // prettier-ignore
    const kept = (y: number, from: number, to: number) =>
      vertices(buildMesh(buildBridges([track, branch, path], valley))).filter(
        (v) => v.offset > 0.7 && v.y * y > 0 && Math.abs(v.y - y) < 0.3 && v.x > from && v.x < to,
      );
    /** The longest stretch without. */
    const longest = (y: number, from: number, to: number) => {
      const at = [from, ...kept(y, from, to).map(({ x }) => x), to].sort((a, b) => a - b);
      return Math.max(...at.map((x, i) => (i ? x - at[i - 1] : 0)));
    };
    expect(longest(-3, 20, 380)).toBeLessThan(10);
    expect(longest(3, 20, 158)).toBeLessThan(10);
    // Nothing between the two where they part.
    expect(kept(3, 200, 225)).toEqual([]);
  });

  it("puts no parapet of a path on the ground across a road there", () => {
    const flat = (x: number) => (x > 0 && x < 60 ? 97 : 100);
    const bridges = buildBridges([piece([[0, 0], [100, 0]], { kind: "path" })], flat); // prettier-ignore
    const road: Road = { points: [[62, 4], [140, 4]], width: 10, family: "road" }; // prettier-ignore
    const parapets = (roads: Road[], y: number) =>
      vertices(buildMesh(bridges, roads)).filter((v) => v.offset > 0.9 && v.x > 80 && Math.abs(v.y - y) < 0.4).length;
    expect(parapets([], 1.5)).toBeGreaterThan(0);
    expect(parapets([road], 1.5)).toBe(0);
    expect(parapets([road], -1.5)).toBeGreaterThan(0);
  });

  describe("a sidewalk beside a road", () => {
    const line = (y: number, extra: Partial<BridgePiece>) =>
      piece(
        [
          [0, y],
          [400, y],
        ],
        extra,
      );
    const mesh = (y: number, half?: number) =>
      vertices(
        buildMesh(buildBridges([line(0, { kind: "primary" }), line(y, { kind: "path" })], valley), [], ({ kind }) =>
          kind === "primary" && half ? { half, index: 0 } : undefined,
        ),
      );
    const parapets = (y: number, half?: number) =>
      [
        ...new Set(
          mesh(y, half)
            .filter((v) => v.offset > 1)
            .map((v) => (v.y > 0.5 * y ? "path" : "road") + Math.sign(v.y - (v.y > 0.5 * y ? y : 0))),
        ),
      ].sort();

    it("has no parapet towards it, however narrow the style draws the road", () => {
      for (const half of [undefined, 5, 2.5]) expect(parapets(7, half)).toEqual(["path1", "road-1"]);
    });

    it("keeps it where the two are apart", () => {
      expect(parapets(12, 2.5)).toEqual(["path-1", "path1", "road-1", "road1"]);
    });

    it("is joined to the road by a slab under its surface", () => {
      const inGap = (half: number) => mesh(7, half).filter(({ y, part, offset }) => part === "path" && offset > 0 && y > 1 && y < half - 0.5);
      expect(inGap(2.5).length).toBeGreaterThan(0);
    });
  });
});

describe("approaches", () => {
  const bridge = piece([
    [0, 0],
    [400, 0],
  ]);
  const road = (points: Point[], extra: Partial<Road> = {}): Road => ({ points, width: 11, family: "road", ...extra });
  const before = road([
    [-200, 0],
    [0, 0],
  ]);
  const build = (...ways: Road[]) => buildBridges([bridge], valley, undefined, ways)[0];

  it("goes on along the course of the road by a share of its length, down to the ground", () => {
    const bend = road([
      [400, 0],
      [410, 0],
      [450, 20],
      [500, 20],
    ]);
    const b = build(before, bend);
    expect(b.approach[0]).toBeCloseTo(32);
    expect(b.approach[1]).toBeCloseTo(32);
    expect(b.length).toBeCloseTo(464);
    expect(b.stations[0].x).toBeCloseTo(-32);
    expect(b.stations[b.stations.length - 1].y).toBeGreaterThan(5);
    for (const [s, end] of [
      [b.stations[0], 0],
      [b.stations[b.stations.length - 1], b.length],
    ] as const) {
      expect(s.base).toBeCloseTo(s.ground);
      expect(rising(b, end)).toBe(0);
    }
    expect(rising(b, 232)).toBe(1);
  });

  it("ends with the bridge where nothing of its kind continues", () => {
    expect(build().approach).toEqual([0, 0]);
    expect(build({ ...before, family: "track" }).approach).toEqual([0, 0]);
  });

  it("goes on over the edge of a tile right behind the bridge", () => {
    const scrap = road([
      [0, 0],
      [-1, 0],
    ]);
    const rest = road([
      [-1, 0],
      [-200, 0],
    ]);
    expect(build(scrap, rest).approach[0]).toBeCloseTo(32);
  });

  it("takes both tracks on that close in on each other at the end of their bridges", () => {
    const track = (points: Point[]): Road => ({ points, width: 5, family: "track" });
    const rails = [
      piece(
        [
          [0, 0],
          [400, 0],
        ],
        { kind: "railway" },
      ),
      piece(
        [
          [0, 0.6],
          [400, 20],
        ],
        { kind: "railway" },
      ),
    ];
    const ways = [
      track([
        [0, 0],
        [-200, 0],
      ]),
      track([
        [0, 0.6],
        [-200, 10.6],
      ]),
    ];
    const bridges = buildBridges(rails, valley, undefined, ways);
    expect(bridges).toHaveLength(2);
    for (const b of bridges) expect(b.approach[0]).toBeGreaterThan(8);
  });

  it("stops at a fork and before a road that crosses", () => {
    const fork = [
      road([
        [0, 0],
        [-100, 10],
      ]),
      road([
        [0, 0],
        [-100, -10],
      ]),
    ];
    expect(build(...fork).approach[0]).toBe(0);
    const cross = road([
      [-25, -50],
      [-25, 50],
    ]);
    expect(build(before, cross).approach[0]).toBeCloseTo(14);
  });

  describe("on a bank", () => {
    /** A cutting of 5 m between the ends of the bridge whose edges the terrain rounds off, 20 m into the road. */
    const cutting = (x: number) => 95 + 5 * Math.min(1, Math.max(0, (Math.abs(x - 200) - 190) / 30));
    const over = (ground: (x: number, y: number) => number, ...ways: Road[]) => buildBridges([bridge], ground, undefined, ways)[0];
    const start = (b: ReturnType<typeof over>) => b.stations[0];

    it("goes on to where the road is level", () => {
      const steep = (x: number) => (x > -36 && x < 436 ? 95 : 100);
      for (const ground of [cutting, steep]) {
        const b = over(ground, before);
        expect(start(b).base).toBeCloseTo(100, 0);
        expect(b.approach[0]).toBeLessThan(56);
      }
    });

    it("does so past a junction", () => {
      const side = road([
        [-4, 0],
        [-4, 80],
      ]);
      const parts = [
        road([
          [0, 0],
          [-4, 0],
        ]),
        road([
          [-4, 0],
          [-200, 0],
        ]),
      ];
      expect(start(over(cutting, side, ...parts)).base).toBeCloseTo(100, 0);
    });

    it("follows its own road at a fork, not the link road straight ahead", () => {
      const fork = (end: Point, properties: object): Road => ({
        ...road([[0, 0], end]),
        look: { properties: { type: "motorway", ...properties }, tileZoom: 14 },
      });
      const b = over(cutting, fork([-200, 0], { ramp: 1 }), fork([-200, 40], {}));
      expect(b.approach[0]).toBeGreaterThan(8);
      expect(start(b).y).toBeCloseTo(-start(b).x * 0.2);
    });

    it("goes on along a path where a small road ends, but no farther than that", () => {
      const path: Road = { ...before, width: 0, family: "path" };
      const small = (kind: BridgePiece["kind"], ground = cutting) => buildBridges([{ ...bridge, kind }], ground, undefined, [path])[0];
      expect(start(small("service")).base).toBeCloseTo(100, 0);
      expect(small("service").approach[0]).toBeLessThan(30);
      expect(small("motorway").approach[0]).toBe(0);
      expect(small("service", () => 95).approach[0]).toBe(0);
    });

    it("does not end in an underpass farther on, but behind it, or before it where the way ahead has not loaded", () => {
      const pit = (x: number) => (x < -27 && x > -51 ? 94 : 100);
      const b = over(pit, before);
      expect(start(b).base).toBeCloseTo(100, 0);
      expect(b.approach[0]).toBeGreaterThan(50);
      const cut = over(
        pit,
        road([
          [-40, 0],
          [0, 0],
        ]),
      );
      expect(start(cut).base).toBeCloseTo(100, 0);
      expect(cut.approach[0]).toBeCloseTo(26, 0);
    });

    it("stops before a road that crosses, unless the bank behind it is higher than a kerb", () => {
      const cross = road([
        [-20, -50],
        [-20, 50],
      ]);
      const bank = (height: number) => (x: number) => 100 - height + height * Math.min(1, Math.max(0, (-x - 6) / 14));
      expect(over(bank(0.8), before, cross).approach[0]).toBeCloseTo(9);
      expect(over(bank(2.5), before, cross).approach[0]).toBeGreaterThan(15);
    });

    it("ends a link road where it runs into its main road", () => {
      const ramp = { ...bridge, ramp: true };
      const link = road(
        [
          [0, 0],
          [-60, 0],
        ],
        { width: 7, look: { properties: { type: "motorway", ramp: 1 }, tileZoom: 15 } },
      );
      const main = road(
        [
          [40, 18],
          [-60, 0],
        ],
        { look: { properties: { type: "motorway" }, tileZoom: 15 } },
      );
      const length = (...ways: Road[]) => buildBridges([ramp], () => 95, undefined, ways)[0].approach[0];
      expect(length(link)).toBeGreaterThan(30);
      expect(length(link, main)).toBeLessThan(length(link) - 5);
    });

    it("ends the tracks in a road with the bridge of the road", () => {
      const track = piece(
        [
          [0, 2],
          [400, 2],
        ],
        { kind: "tram" },
      );
      const rails = road(
        [
          [0, 2],
          [-200, 2],
        ],
        { width: 5, family: "track" },
      );
      const fork = [
        road([
          [0, 0],
          [-100, 10],
        ]),
        road([
          [0, 0],
          [-100, -10],
        ]),
      ];
      const tram = (...ways: Road[]) => buildBridges([bridge, track], () => 95, undefined, [rails, ...ways]).find(({ kind }) => kind === "tram")!;
      expect(tram(before).approach[0]).toBeGreaterThan(20);
      expect(tram(...fork).approach[0]).toBe(0);
    });

    it("leaves a road that slopes down to its bridge alone", () => {
      const slope = (x: number) => (x < 0 ? 95 - x * 0.09 : 95);
      expect(over(slope, before).approach[0]).toBeCloseTo(32);
    });

    it("shares the way with a bridge that comes from the other side", () => {
      const short = road([
        [-30, 0],
        [0, 0],
      ]);
      const other = piece([
        [-30, 0],
        [-200, 0],
      ]);
      const bridges = buildBridges([bridge, other], cutting, undefined, [short]);
      expect(bridges[0].approach[0]).toBeCloseTo(15);
      expect(bridges[0].approach[0] + bridges[1].approach[0]).toBeLessThanOrEqual(30);
      expect(over(cutting, short).approach[0]).toBeGreaterThan(15);
    });
  });

  it("puts the end of the deck under the ground", () => {
    const mesh = vertices(buildMesh([build(before)], []));
    const tip = mesh.filter((v) => v.x < -31.9 && v.n[2] > 0.9);
    expect(tip.length).toBeGreaterThan(0);
    for (const v of tip) expect(v.z).toBeLessThan(100);
    expect(
      mesh.every((v) =>
        Object.values(v)
          .flat()
          .every((n) => typeof n === "string" || Number.isFinite(n)),
      ),
    ).toBe(true);
  });
});

describe("in steps", () => {
  const pieces = [
    piece([
      [-50, 0],
      [450, 0],
    ]),
    piece(
      [
        [200, -80],
        [200, 80],
      ],
      { kind: "path", layer: 1 },
    ),
  ];
  const ground = (x: number) => valley(x);

  it("builds the same bridges and the same mesh as at once", () => {
    const steps = bridgeSteps(pieces, ground);
    let count = 0;
    let step = steps.next();
    for (; !step.done; step = steps.next()) count++;
    expect(count).toBeGreaterThan(pieces.length);
    expect(step.value).toEqual(buildBridges(pieces, ground));
    expect(finish(meshSteps(step.value))).toEqual(buildMesh(buildBridges(pieces, ground)));
  });
});

describe("Grid", () => {
  it("finds what was added after it was asked", () => {
    const grid = new Grid<string>(10);
    grid.add(1, 1, "a");
    expect(grid.near(5, 5)).toEqual(["a"]);
    expect(grid.near(5, 5)).toBe(grid.near(6, 6));
    grid.add(12, 1, "b");
    expect(grid.near(5, 5)).toEqual(["a", "b"]);
    expect(grid.near(35, 5)).toEqual([]);
  });
});

describe("bridgeFilter", () => {
  const kinds = ["motorway", "railway", "secondary", "minor"] as const;
  const takenBy = (spec: ReturnType<typeof bridgeFilter>) => {
    const { filter } = featureFilter(spec, "filter");
    return (type: string) =>
      [6, 12, 13, 14].filter((zoom) => filter({ zoom } as never, { type: 2, properties: { type, subtype: "rail", crossing: "bridge" } } as never));
  };

  it("takes the kinds of long bridges from all tiles, unless the map is a globe", () => {
    const far = takenBy(bridgeFilter(kinds, 14, true));
    expect(kinds.map(far)).toEqual([[6, 12, 13, 14], [6, 12, 13, 14], [6, 12, 13, 14], [14]]);
    const globe = takenBy(bridgeFilter(kinds, 14, false));
    for (const kind of kinds) expect(globe(kind)).toEqual([14]);
  });

  it("has decks in the finest tiles, for the first kinds one zoom earlier", () => {
    const decks = takenBy(deckFilter(kinds, 14));
    expect(kinds.map(decks)).toEqual([[13, 14], [13, 14], [14], [14]]);
    for (const kind of kinds) expect(decks(kind)).toEqual([6, 12, 13, 14].filter((zoom) => hasDeck(kind, zoom, 14)));
  });
});

describe("kindOf", () => {
  const kinds = Object.keys(BRIDGE_PROFILES) as BridgeKind[];
  it("tells the kind from type and subtype, and only of the kinds asked for", () => {
    for (const type of ["motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service", "track"]) expect(kindOf({ type }, kinds)).toBe(type);
    expect(kindOf({ type: "railway", subtype: "rail" }, kinds)).toBe("railway");
    expect(kindOf({ type: "railway", subtype: "subway" }, kinds)).toBe("light_rail");
    expect(kindOf({ type: "railway", subtype: "monorail" }, kinds)).toBe("light_rail");
    expect(kindOf({ type: "railway", subtype: "tram" }, kinds)).toBe("tram");
    expect(kindOf({ type: "railway", subtype: "miniature" }, kinds)).toBeUndefined();
    expect(kindOf({ type: "path", subtype: "footway" }, kinds)).toBe("path");
    expect(kindOf({ type: "path", subtype: "corridor" }, kinds)).toBeUndefined();
    expect(kindOf({ type: "trunk" }, ["motorway"])).toBeUndefined();
  });
});

describe("clipLine", () => {
  it("cuts a line at the box and tells the cut ends", () => {
    expect(
      clipLine(
        [
          [-5, 5],
          [5, 5],
          [15, 5],
        ],
        [0, 0, 10, 10],
      ),
    ).toEqual([
      {
        points: [
          [0, 5],
          [5, 5],
          [10, 5],
        ],
        cut: [true, true],
      },
    ]);
    expect(
      clipLine(
        [
          [1, 1],
          [2, 2],
        ],
        [0, 0, 10, 10],
      ),
    ).toEqual([
      {
        points: [
          [1, 1],
          [2, 2],
        ],
        cut: [false, false],
      },
    ]);
    expect(
      clipLine(
        [
          [1, 1],
          [1, 20],
          [5, 20],
          [5, 1],
        ],
        [0, 0, 10, 10],
      ),
    ).toHaveLength(2);
    expect(
      clipLine(
        [
          [20, 1],
          [20, 5],
        ],
        [0, 0, 10, 10],
      ),
    ).toEqual([]);
  });
});
