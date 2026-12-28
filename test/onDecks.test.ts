import { describe, expect, it } from "vitest";
import { OnDecks, type DeckCourse } from "../src/appLines/onDecks";
import type { Point } from "../src/bridges/types";

/** A deck above flat ground through points of x, y and height. */
const deck = (points: [number, number, number][], options: Partial<DeckCourse> = {}): DeckCourse => ({
  points: points.map(([x, y, height]) => ({ x, y, base: 0, offset: height, ground: 0 })),
  half: 3,
  track: false,
  open: [false, false],
  ...options,
});
/** Up to a height and down again, at both ends some way along the ground as `BridgeLayer` builds them. */
const bridge = (from: number, to: number, y: number, height: number, options?: Partial<DeckCourse>) =>
  deck(
    [
      [from - 10, y, 0],
      [from, y, 0],
      [from + 50, y, height],
      [to - 50, y, height],
      [to, y, 0],
      [to + 10, y, 0],
    ],
    options,
  );
const place = (decks: DeckCourse[], line: Point[], ways: Point[][] = []) => new OnDecks(decks, () => ways, 1).place(line);
const along = (y: number, from = -100, to = 300): Point[] => [
  [from, y],
  [to, y],
];
const highest = (placed: ReturnType<typeof place>) => Math.max(...placed!.lifted.flat().map(({ offset }) => offset));

describe("OnDecks", () => {
  it("lifts a route onto the bridge it goes over, from where the deck begins on", () => {
    const placed = place([bridge(0, 200, 0, 10)], along(0), [along(0, -100, 0), along(0, 200, 300)])!;
    expect(placed.lifted).toHaveLength(1);
    const [points] = placed.lifted;
    expect(points[0]).toMatchObject({ offset: expect.closeTo(0), at: expect.closeTo(90, 1) });
    expect(points[points.length - 1].x).toBeCloseTo(210, 1);
    expect(highest(placed)).toBeCloseTo(10);
    expect(placed.rest).toEqual([
      [0, [expect.closeTo(-10, 1), 0]],
      [[expect.closeTo(210, 1), 0], 1],
    ]);
  });

  it("keeps the points of the line on the ground, and leaves nothing there if it starts and ends on the bridge", () => {
    const line: Point[] = [-100, -50, 100, 250, 300].map((x) => [x, 0]);
    expect(place([bridge(0, 200, 0, 10)], line)!.rest).toEqual([
      [0, 1, [expect.closeTo(-10, 1), 0]],
      [[expect.closeTo(210, 1), 0], 3, 4],
    ]);
    expect(place([bridge(0, 200, 0, 10)], along(0, 40, 160))!.rest).toEqual([]);
  });

  it("lifts it on a low bridge too, but not where the deck ends in the ground", () => {
    expect(place([bridge(0, 200, 0, 0.2)], along(0))!.lifted).toHaveLength(1);
    const inSlope = bridge(0, 200, 0, 10);
    inSlope.points[0].ground = inSlope.points[1].ground = 5;
    const [points] = place([inSlope], along(0))!.lifted;
    // The deck comes out of the slope over 50 m, in which it rises by 10 m.
    expect(points[0].x).toBeCloseTo(((5 - 0.3) / 15) * 50, 1);
  });

  it("leaves what is not on a bridge", () => {
    const decks = [bridge(0, 200, 0, 10)];
    expect(place(decks, along(40))).toBeUndefined();
    expect(place(decks, along(0, 210, 300))).toBeUndefined();
    expect(place(decks, [[0, 0]])).toBeUndefined();
    expect(place([], along(0))).toBeUndefined();
  });

  it("leaves a route that passes below", () => {
    const line: Point[] = [
      [100, -80],
      [100, 80],
    ];
    expect(place([bridge(0, 200, 0, 10)], line, [line])).toBeUndefined();
  });

  it("leaves a street that runs along under an elevated road", () => {
    const elevated = deck([
      [-500, 0, 8],
      [500, 0, 8],
    ]);
    expect(place([elevated], along(0), [along(0)])).toBeUndefined();
    // Even where the tiles have no way for it: nobody gets up there.
    expect(place([bridge(-400, 600, 0, 8)], along(2), [along(2)])).toBeUndefined();
  });

  it("goes over a bridge whose end has not loaded", () => {
    const cut = deck(
      [
        [0, 0, 10],
        [200, 0, 10],
      ],
      { open: [true, true] },
    );
    expect(highest(place([cut], along(0)))).toBe(10);
  });

  it("moves a recorded track that runs beside the deck onto it, without a kink", () => {
    const [points] = place([bridge(0, 200, 0, 10)], along(8))!.lifted;
    expect(points[0].y).toBeCloseTo(8);
    for (const { at, y } of points) if (at > 120 && at < 280) expect(y).toBeCloseTo(2.4);
    for (let i = 1; i < points.length; i++) expect(Math.abs(points[i].y - points[i - 1].y)).toBeLessThan(2.5);
  });

  it("stays on the deck it has come up on, however the recorded track wobbles", () => {
    const upper = bridge(-100, 300, 3, 12);
    const lower = bridge(0, 200, -1, 5);
    const wobbly = (y: number, from: number, to: number) => {
      const line: Point[] = [];
      for (let x = from; x <= to; x += 5) line.push([x, y + 4 * Math.sin(x / 9)]);
      return line;
    };
    const up = place([upper, lower], wobbly(3, -130, 330))!;
    expect(up.lifted).toHaveLength(1);
    expect(highest(up)).toBe(12);
    const way = [along(-1, -300, 0), along(-1, 200, 500)];
    expect(highest(place([bridge(-300, 500, 3, 12), lower], along(-1, -40, 240), way))).toBeCloseTo(5);
  });

  it("takes the road rather than the tracks beside it", () => {
    const decks = [bridge(0, 200, 0, 10, { half: 2 }), bridge(0, 200, 4, 7, { half: 2, track: true })];
    expect(highest(place(decks, along(3)))).toBeCloseTo(10);
    expect(highest(place([decks[1]], along(4)))).toBeCloseTo(7);
  });

  describe("tunnels", () => {
    /** Through a mountain between two valleys at 0 m; the road is level, but 7 m down in the middle. */
    const tunnel = (from: number, to: number, y = 0, options?: Partial<DeckCourse>): DeckCourse => ({
      points: Array.from({ length: 21 }, (_, i) => {
        const x = from + ((to - from) * i) / 20;
        return { x, y, base: 0, offset: 0, ground: Math.min(x - from, to - x) * 0.5 };
      }),
      half: 5,
      track: false,
      open: [false, false],
      buried: true,
      ...options,
    });
    const roads = [along(0, -300, 0), along(0, 1000, 1300)];

    it("take the route that goes in at one end and comes out at the other", () => {
      const placed = place([tunnel(0, 1000)], along(0, -200, 1200), roads)!;
      expect(placed.lifted).toEqual([]);
      expect(placed.buried).toHaveLength(1);
      const [points] = placed.buried;
      expect(points[0].x).toBeLessThan(4);
      expect(points[points.length - 1].x).toBeGreaterThan(996);
      expect(placed.rest).toEqual([
        [0, [points[0].x, 0]],
        [[points[points.length - 1].x, 0], 1],
      ]);
    });

    it("leave a path that crosses above, or runs along up there", () => {
      const crossing: Point[] = [
        [500, -200],
        [500, 200],
      ];
      expect(place([tunnel(0, 1000)], crossing, [crossing])).toBeUndefined();
      expect(place([tunnel(0, 1000)], along(3, 200, 800), [along(3, 200, 800)])).toBeUndefined();
      // Nor does it fall in where the map has no path.
      const over: Point[] = [
        [300, -100],
        [300, 2],
        [700, 2],
        [700, 100],
      ];
      expect(place([tunnel(0, 1000)], over)).toBeUndefined();
    });

    it("do not let a recorded track surface halfway", () => {
      // Straight from one portal to the other, while the tunnel bends.
      const bent = tunnel(0, 1000);
      for (const p of bent.points) p.y = 60 * Math.sin((p.x / 1000) * Math.PI);
      expect(place([bent], along(0, -200, 1200), roads)).toBeUndefined();
      const beside = place([tunnel(0, 1000)], along(7, -200, 1200), roads)!;
      expect(beside.buried).toHaveLength(1);
      for (const { at, y } of beside.buried[0]) if (at > 220 && at < 1180) expect(y).toBeCloseTo(4.4);
    });

    it("take a route that starts inside, or comes in where a tile has not loaded", () => {
      expect(place([tunnel(0, 1000)], along(0, 500, 1200), roads)!.buried).toHaveLength(1);
      const cut = tunnel(0, 1000, 0, { open: [false, true] });
      cut.points = cut.points.slice(0, 11);
      expect(place([cut], along(0, -200, 1200), roads)!.buried).toHaveLength(1);
    });

    it("follow a bridge", () => {
      const placed = place([bridge(-300, 0, 0, 20), tunnel(0, 1000)], along(0, -500, 1200), [along(0, -500, -300), along(0, 1000, 1300)])!;
      expect(placed.lifted).toHaveLength(1);
      expect(placed.buried).toHaveLength(1);
      const [bridgeEnd, tunnelStart] = [placed.lifted[0][placed.lifted[0].length - 1], placed.buried[0][0]];
      expect(tunnelStart.at).toBeGreaterThanOrEqual(bridgeEnd.at);
      expect(placed.rest).toContainEqual([
        [bridgeEnd.x, bridgeEnd.y],
        [tunnelStart.x, tunnelStart.y],
      ]);
    });
  });

  it("measures the height above the terrain as the map exaggerates it", () => {
    const low: DeckCourse = { ...deck([]), points: [0, 200].map((x) => ({ x, y: 0, base: 100, offset: 0.2, ground: 100.2 })) };
    const at = (exaggeration: number) => new OnDecks([low], () => [], exaggeration).place(along(0));
    expect(at(1)?.lifted).toHaveLength(1);
    expect(at(3)).toBeUndefined();
  });
});
