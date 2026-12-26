import type { LineLayerSpecification } from "maplibre-gl";
import { describe, expect, it } from "vitest";
import type { Point } from "../src/bridges/types";
import { buildRibbons, looksAlong, RIBBON_FLOATS, sidesOf, StyleLines, TEXELS, type Look } from "../src/styleLines";

const layer = (id: string, filter: unknown, paint: object, rest: object = {}) =>
  ({ id, type: "line", source: "mtk", "source-layer": "road", filter, paint, ...rest }) as LineLayerSpecification;
const isType = (type: string) => ["==", ["get", "type"], type];
const LAYERS = [
  layer("glow", isType("motorway"), { "line-color": "#ffffff", "line-opacity": 0.5, "line-width": 40, "line-blur": 30 }),
  layer("casing", isType("motorway"), { "line-color": "#000000", "line-width": 2, "line-gap-width": 10 }),
  layer("rail", isType("railway"), {
    "line-color": ["case", ["has", "service"], "#ff0000", "#0000ff"],
    "line-width": ["interpolate", ["linear"], ["zoom"], 14, 2, 16, 4],
    "line-dasharray": [4, 3],
  }),
  layer("hidden", isType("railway"), { "line-color": "#ffffff" }, { layout: { visibility: "none" } }),
  layer("late", isType("railway"), { "line-color": "#ffffff", "line-width": 1 }, { minzoom: 16 }),
];
const look = (properties: Record<string, unknown>): Look => ({ properties, tileZoom: 14 });
/** Metres per pixel on the equator. */
const metres = (zoom: number) => 78271.517 / 2 ** zoom;

describe("StyleLines", () => {
  const rowsOf = (lines: StyleLines, l: Look, zoom: number) => {
    const rows = lines.linesOf(l);
    const table = lines.table(zoom, 0);
    return rows.map((row) => [...table.slice(row * TEXELS * 4, (row + 1) * TEXELS * 4)]);
  };

  it("draws a feature with the layers whose filter it passes, in the style's order", () => {
    const lines = new StyleLines(LAYERS);
    expect(lines.linesOf(look({ type: "motorway" })).map((l) => lines.orderOf(l))).toEqual([0, 1]);
    expect(lines.linesOf(look({ type: "path" }))).toEqual([]);
  });

  it("shares the rows of features that look the same", () => {
    const lines = new StyleLines(LAYERS);
    const rows = lines.linesOf(look({ type: "railway", name: "A" }));
    expect(lines.linesOf(look({ type: "railway", name: "B" }))).toEqual(rows);
    expect(lines.linesOf(look({ type: "railway", service: "yard" }))).not.toEqual(rows);
  });

  it("evaluates colour, width and dashes at the zoom", () => {
    const lines = new StyleLines(LAYERS);
    const [rail, late] = rowsOf(lines, look({ type: "railway" }), 15);
    expect(rail.slice(0, 4)).toEqual([0, 0, 1, 1]);
    expect(rail[4] / metres(15)).toBeCloseTo(1.5); // half of 3 px
    expect(rail[8] / metres(15)).toBeCloseTo(12);
    expect(rail[12] / metres(15)).toBeCloseTo(21);
    expect(late[3]).toBe(0); // from zoom 16 on
    // Within a zoom the dashes keep their length on the ground.
    const [half] = rowsOf(lines, look({ type: "railway" }), 15.5);
    expect(half[12]).toBeCloseTo(rail[12]);
    expect(half[4] / metres(15.5)).toBeCloseTo(1.75);
  });

  it("knows a gap between two lines, and a glow", () => {
    const [glow, casing] = rowsOf(new StyleLines(LAYERS), look({ type: "motorway" }), 14);
    expect(glow.slice(0, 4)).toEqual([0.5, 0.5, 0.5, 0.5]);
    expect(glow[14]).toBe(1);
    expect(casing[4] / metres(14)).toBeCloseTo(7);
    expect(casing[5] / metres(14)).toBeCloseTo(5);
    expect(casing[14]).toBe(0);
  });

  it("reads the map's global state", () => {
    const lines = new StyleLines([layer("a", isType("path"), { "line-color": "#fff", "line-width": ["global-state", "width"] })]);
    expect(lines.usesState).toBe(true);
    const row = lines.linesOf(look({ type: "path" }))[0];
    expect(lines.table(0, 0, { width: 2 })[row * TEXELS * 4 + 4]).toBeCloseTo(metres(0), -1);
  });
});

describe("ribbons", () => {
  const line = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
  ];

  it("keep their width in a bend", () => {
    const [start, bend] = sidesOf(line);
    expect(start).toEqual([-0, 1]);
    expect(bend[0]).toBeCloseTo(-1);
    expect(bend[1]).toBeCloseTo(1);
  });

  it("are sorted by the style's layers", () => {
    const lines = new StyleLines(LAYERS);
    const points = line.map((p, i) => ({ ...p, side: sidesOf(line)[i], at: i * 100, base: 5, offset: 0 }));
    const rail = { points, looks: [look({ type: "railway" }), look({ type: "railway" })] };
    const road = { points, looks: [look({ type: "motorway" }), undefined] };
    const vertices = buildRibbons([rail, road], lines);
    expect(vertices.length).toBe((2 + 2 * 2) * 6 * RIBBON_FLOATS);
    const orders = Array.from({ length: vertices.length / RIBBON_FLOATS }, (_, i) => lines.orderOf(vertices[i * RIBBON_FLOATS + 8]));
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
  });

  it("turn to the viewer where they hang in the air, with the same rise on both sides of a point", () => {
    const lines = new StyleLines(LAYERS);
    const points = line.map((p, i) => ({ ...p, side: sidesOf(line)[i], at: i * 100, base: i * 10, offset: i === 2 ? 30 : 0 }));
    const looks = [look({ type: "motorway" }), look({ type: "motorway" })];
    const of = (facing: boolean, k: number) => {
      const vertices = buildRibbons([{ points, looks, facing }], lines);
      return Array.from({ length: 12 }, (_, i) => vertices[i * RIBBON_FLOATS + k]);
    };
    expect(new Set(of(true, 9))).toEqual(new Set([-1]));
    const rises = of(true, 10);
    expect(rises[0]).toBeCloseTo(0.1);
    expect([rises[2], rises[6]].map((r) => Math.round(r * 100))).toEqual([25, 25]);
    expect(new Set(of(false, 10))).toEqual(new Set([0]));
  });

  it("look like the piece of the tiles they run on, and beyond it like the next stretch", () => {
    const piece = (kind: string, points: Point[], name: string) => ({ kind, points, ...look({ name }) });
    const looks = looksAlong([
      piece(
        "railway",
        [
          [0, 0],
          [60, 0],
        ],
        "a",
      ),
      piece(
        "railway",
        [
          [60, 0],
          [120, 0],
        ],
        "b",
      ),
      piece(
        "path",
        [
          [0, 1],
          [120, 1],
        ],
        "c",
      ),
    ])(
      "railway",
      [-40, -10, 30, 60, 90, 150].map((x) => ({ x, y: 0 })),
    );
    expect(looks.map((l) => l?.properties.name)).toEqual(["a", "a", "a", "b", "b"]);
  });

  it("take the routes of the ground they go on along", () => {
    const run = (kind: string, from: number, to: number, y: number, properties: object) => {
      const points: Point[] = [
        [from, y],
        [to, y],
      ];
      return { kind, points, ...look({ ...properties }) };
    };
    const stations = [-20, 0, 60, 80].map((x) => ({ x, y: 0 }));
    const ground = [
      run("road", -100, 0, 0, { type: "minor", walking_network: "lwn" }),
      run("road", 60, 200, 0, { type: "minor", name: "B" }),
      run("path", -100, 200, 0, { type: "path", walking_network: "iwn" }),
    ];
    const looks = looksAlong([run("minor", 0, 60, 0, { type: "minor", crossing: "bridge", walking_network: "nwn" })], ground)("minor", stations, "road");
    expect(looks.map((l) => l?.properties)).toEqual([
      { type: "minor", crossing: "bridge", walking_network: "lwn" },
      { type: "minor", crossing: "bridge", walking_network: "nwn" },
      { type: "minor", crossing: "bridge" },
    ]);
  });
});

describe("routes on a road's deck", () => {
  const hasRoute = (key: string) => ["has", key];
  const STYLE = [
    layer("glow", isType("minor"), { "line-color": "#ffffff", "line-width": 90, "line-blur": 80 }),
    layer("hiking", hasRoute("walking_network"), { "line-color": "#ff0000", "line-width": 40 }),
    layer("casing", isType("minor"), { "line-color": "#0000ff", "line-width": 2, "line-gap-width": 20 }),
    layer("road", isType("minor"), { "line-color": "#ffffff", "line-width": 20 }),
    layer("cycling", hasRoute("cycling_network"), { "line-color": "#8800ff", "line-width": 10 }),
  ];
  const layersOf = (properties: Record<string, unknown>) => {
    const lines = new StyleLines(STYLE);
    return lines.routesOf(look(properties)).map((line) => lines.orderOf(line));
  };

  it("are drawn with what the style has over them, but for the edges of the road", () => {
    expect(layersOf({ type: "minor", walking_network: "lwn" })).toEqual([1, 3]);
    expect(layersOf({ type: "minor", cycling_network: "icn" })).toEqual([4]);
    expect(layersOf({ type: "minor", walking_network: "lwn", cycling_network: "icn" })).toEqual([1, 3, 4]);
  });

  it("are only looked for in a style that has some", () => {
    expect(new StyleLines(STYLE).hasRoutes).toBe(true);
    expect(new StyleLines(LAYERS).hasRoutes).toBe(false);
  });

  it("are not there for a road without one", () => {
    expect(layersOf({ type: "minor", name: "A" })).toEqual([]);
  });

  it("know the widest of their lines, to fit onto the deck together", () => {
    const lines = new StyleLines(STYLE);
    const rows = lines.linesOf(look({ type: "minor", walking_network: "lwn" }));
    const table = lines.table(14, 0);
    for (const row of rows) expect(table[row * TEXELS * 4 + 15] / metres(14)).toBeCloseTo(20); // half of 40 px, not the glow
    const points = [0, 100].map((x, i) => ({ x, y: 0, side: [0, 1] as Point, at: i * 100, base: 0, offset: 0 }));
    const vertices = buildRibbons([{ points, looks: [look({ type: "minor", walking_network: "lwn" })], reach: 3, routes: true }], lines);
    expect(vertices.length).toBe(2 * 6 * RIBBON_FLOATS);
    expect(vertices[11]).toBe(1);
  });
});
