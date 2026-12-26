import { featureFilter, normalizePropertyExpression, type StylePropertySpecification } from "@maplibre/maplibre-gl-style-spec";
import type { LineLayerSpecification } from "maplibre-gl";
import { closest, Grid } from "./bridges/network";
import type { Point } from "./bridges/types";

/** What a style says of a feature: its properties and the zoom of its tile. */
export interface Look {
  properties: Record<string, unknown>;
  tileZoom: number;
}

/** Floats per line in the table of {@link StyleLines.table}: four texels of four. */
export const TEXELS = 4;
/** Numbers of a `line-dasharray` that are drawn; two dashes and two gaps. */
const DASHES = 4;
/** Metres per pixel at zoom 0 on the equator. */
const EQUATOR_PX = 40075016.686 / 512;

type Evaluate = (zoom: number, properties: Record<string, unknown>, globalState: Record<string, unknown>) => unknown;
type Name = "line-color" | "line-opacity" | "line-width" | "line-gap-width" | "line-blur" | "line-offset" | "line-dasharray" | "line-cap";
type Color = { r: number; g: number; b: number; a: number };
const PAINT = ["line-color", "line-opacity", "line-width", "line-gap-width", "line-blur", "line-offset", "line-dasharray"] as const;

const LINE_STRING = 2;

/** What the tiles say of the routes and cycle lanes along a way; without it, it is a way like others. */
const ROUTE = /network$|^bicycle/;
const pick = (properties: Look["properties"], route: boolean) => Object.fromEntries(Object.entries(properties).filter(([k]) => ROUTE.test(k) === route));
/** A look with the routes of another way. */
const withRoutesOf = ({ properties, tileZoom }: Look, other: Look): Look => ({
  properties: { ...pick(properties, false), ...pick(other.properties, true) },
  tileZoom,
});

const parameters = { interpolated: true, parameters: ["zoom", "feature", "global-state"] };
const NUMBER = { type: "number", default: 0, expression: parameters, "property-type": "data-driven" };
/** The properties as the style specification has them; its own list would bring all other layer types along. */
const SPEC = {
  "line-color": { ...NUMBER, type: "color", default: "#000000" },
  "line-opacity": { ...NUMBER, default: 1 },
  "line-width": { ...NUMBER, default: 1 },
  "line-gap-width": NUMBER,
  "line-blur": NUMBER,
  "line-offset": NUMBER,
  "line-dasharray": { ...NUMBER, type: "array", value: "number", default: undefined, expression: { ...parameters, interpolated: false } },
  "line-cap": { ...NUMBER, type: "enum", values: { butt: {}, round: {}, square: {} }, default: "butt", expression: { ...parameters, interpolated: false } },
} as unknown as Record<Name, StylePropertySpecification & { default?: unknown }>;

/** A value of the style, constant or expression; undefined where MapLibre would not take it either. */
function compile(name: Name, value: unknown): Evaluate {
  const spec = SPEC[name];
  let expression: ReturnType<typeof normalizePropertyExpression>;
  try {
    expression = normalizePropertyExpression((value ?? spec.default) as never, name, spec);
  } catch {
    return () => undefined;
  }
  return (zoom, properties, globalState) => expression.evaluate({ zoom, globalState } as never, { type: LINE_STRING, properties } as never, {});
}

interface Drawn {
  id: string;
  matches: (look: Look) => boolean;
  /** Two lines with a gap between them, or a blurred one: the edges of a road and its shadow. */
  edge: boolean;
  evaluate: Record<Name, Evaluate>;
  minzoom: number;
  maxzoom: number;
}

/** The properties of a feature that an expression reads. */
function keysOf(value: unknown, keys: Set<string>) {
  if (!Array.isArray(value)) return;
  if ((value[0] === "get" || value[0] === "has") && typeof value[1] === "string") keys.add(value[1]);
  for (const v of value) keysOf(v, keys);
}

/** Whether a layer's filter asks for a route or a cycle lane. */
export function isRouteLayer({ filter }: LineLayerSpecification): boolean {
  const keys = new Set<string>();
  keysOf(filter, keys);
  return [...keys].some((key) => ROUTE.test(key));
}

/**
 * The style's own line layers, for lines that are drawn somewhere else than on the ground: which of them draw a feature,
 * and in what colour, width and dashes at a zoom. A `line-pattern` or `line-gradient` is not drawn.
 */
export class StyleLines {
  private readonly layers: Drawn[];
  /** The properties the layers read: features that agree on them look the same. */
  private readonly keys: string[];
  private readonly known = new Map<string, number[]>();
  private readonly routes = new Map<number[], number[]>();
  /** What to draw: a layer with the properties of a feature. The order is that of their first use, not of the style. */
  private readonly entries: { layer: number; properties: Record<string, unknown>; together: number[] }[] = [];
  /** Whether the values change with the map's global state. */
  readonly usesState: boolean;
  /** Whether any layer draws routes or cycle lanes. */
  readonly hasRoutes: boolean;

  constructor(
    layers: LineLayerSpecification[],
    private readonly globalState: Record<string, unknown> = {},
  ) {
    const keys = new Set<string>();
    const drawn = layers.filter(({ paint, layout }) => layout?.visibility !== "none" && !paint?.["line-pattern"] && !paint?.["line-gradient"]);
    this.hasRoutes = drawn.some(isRouteLayer);
    this.usesState = JSON.stringify(drawn).includes('"global-state"');
    this.layers = drawn.map(({ id, filter, paint = {}, layout = {}, minzoom = 0, maxzoom = 25 }) => {
      for (const value of [filter, ...Object.values(paint), layout["line-cap"]]) keysOf(value, keys);
      const compiled = featureFilter(filter as never, "filter");
      return {
        id,
        edge: paint["line-gap-width"] !== undefined || paint["line-blur"] !== undefined,
        matches: ({ properties, tileZoom }) =>
          compiled.filter({ zoom: tileZoom, globalState: this.globalState } as never, { type: LINE_STRING, properties } as never),
        evaluate: Object.fromEntries(
          [...PAINT, "line-cap" as const].map((name) => [name, compile(name, name === "line-cap" ? layout[name] : (paint as Record<string, unknown>)[name])]),
        ) as Record<Name, Evaluate>,
        minzoom,
        maxzoom,
      };
    });
    this.keys = [...keys];
  }

  /** The lines that draw a feature, as rows of the table. */
  linesOf(look: Look): number[] {
    const key = JSON.stringify([look.tileZoom, ...this.keys.map((k) => look.properties[k] ?? null)]);
    let lines = this.known.get(key);
    if (!lines) {
      lines = [];
      for (let layer = 0; layer < this.layers.length; layer++)
        if (this.layers[layer].matches(look)) lines.push(this.entries.push({ layer, properties: look.properties, together: lines }) - 1);
      this.known.set(key, lines);
    }
    return lines;
  }

  /**
   * The lines that draw a route or a cycle lane along a way, with what the style draws over them: a route may be a wide
   * line below that of its road. Not the edges and the shadow of the road, a deck has its own. None where the style has none.
   */
  routesOf(look: Look): number[] {
    const all = this.linesOf(look);
    let lines = this.routes.get(all);
    if (!lines) {
      const plain = { ...look, properties: pick(look.properties, false) };
      const drawers = all.map((line) => this.layers[this.entries[line].layer]);
      const first = drawers.findIndex((layer) => !layer.matches(plain));
      lines = first < 0 ? [] : all.filter((_, i) => i >= first && !(drawers[i].edge && drawers[i].matches(plain)));
      this.routes.set(all, lines);
    }
    return lines;
  }

  /** The ids of the layers that draw a feature. */
  layersOf(look: Look): string[] {
    return this.linesOf(look).map((line) => this.layers[this.entries[line].layer].id);
  }

  /** The style's order of a row: what has a higher one is drawn over the others. */
  orderOf(line: number): number {
    return this.entries[line].layer;
  }

  get size(): number {
    return this.entries.length;
  }

  /**
   * How every row looks at a zoom, lengths in metres on the ground: premultiplied colour | outer edge, inner edge (a gap),
   * blur, offset | dashes and gaps in turn | sum of these, 1 for round caps, 1 for a shadow or glow that is mostly blur, outer edge of
   * the widest line of the feature.
   */
  table(zoom: number, latitude: number, globalState = this.globalState): Float32Array {
    const out = new Float32Array(this.entries.length * TEXELS * 4);
    const metres = (EQUATOR_PX * Math.cos((latitude * Math.PI) / 180)) / 2 ** zoom;
    this.entries.forEach(({ layer, properties }, i) => {
      const { evaluate, minzoom, maxzoom } = this.layers[layer];
      if (zoom < minzoom || zoom >= maxzoom) return;
      const value = (name: Name, at = zoom) => evaluate[name](at, properties, globalState);
      const number = (name: Name, at?: number) => Number(value(name, at) ?? 0);
      const color = value("line-color") as Color | undefined;
      const width = number("line-width");
      const opacity = number("line-opacity");
      if (!color || !(width > 0) || !(opacity > 0)) return;
      const gap = number("line-gap-width") / 2;
      const blur = number("line-blur");
      const row = i * TEXELS * 4;
      out.set(
        [color.r, color.g, color.b, color.a].map((c) => c * opacity),
        row,
      );
      out.set(
        [gap > 0 ? gap + width : width / 2, gap, blur, number("line-offset")].map((v) => v * metres),
        row + 4,
      );
      // MapLibre keeps the dashes of a whole zoom, so that they do not run along the line while the map zooms.
      const floor = Math.floor(zoom);
      const dashes = value("line-dasharray", floor) as number[] | undefined;
      if (dashes?.length) {
        const unit = number("line-width", floor) * metres * 2 ** (zoom - floor);
        const even = dashes.length % 2 ? [...dashes, ...dashes] : dashes;
        const drawn = even.slice(0, DASHES).map((d) => d * unit);
        out.set(drawn, row + 8);
        out[row + 12] = drawn.reduce((a, b) => a + b, 0);
      }
      out[row + 13] = value("line-cap") === "round" ? 1 : 0;
      out[row + 14] = blur > width / 2 ? 1 : 0;
    });
    this.entries.forEach(({ together }, i) => {
      out[i * TEXELS * 4 + 15] = Math.max(...together.map((line) => line * TEXELS * 4).map((row) => (out[row + 14] ? 0 : out[row + 4])));
    });
    return out;
  }
}

/** Floats per vertex of a ribbon: x, y, base, offset | to the side (2), along, side (±1) | row, reach, rise, 1 to fit the lines into it. */
export const RIBBON_FLOATS = 12;

/** A line's course: `side` points to its left, as long as it takes for the line to keep its width in a bend. */
export interface RibbonPoint {
  x: number;
  y: number;
  side: Point;
  at: number;
  /** Height that scales with the terrain's exaggeration, and on top of it one that does not. */
  base: number;
  offset: number;
}
export interface Ribbon {
  points: RibbonPoint[];
  /** What is drawn from a point to the next. */
  looks: (Look | undefined)[];
  /** On a deck: how far (m) to each side of the middle. Shadows and glows of the style are left out there. */
  reach?: number;
  /** On the deck of a road, which is the road's surface itself: only {@link StyleLines.routesOf}, narrowed so that all fits onto the deck. */
  routes?: boolean;
  /** Turned to the viewer all along, not lying flat: a line in the air, which would vanish when seen from the side. */
  facing?: boolean;
}

/** The sides of a line at each of its points, see {@link RibbonPoint}. */
export function sidesOf(line: { x: number; y: number }[]): Point[] {
  const direction = (a: { x: number; y: number }, b: { x: number; y: number }): Point => {
    const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return [(b.x - a.x) / d, (b.y - a.y) / d];
  };
  return line.map((_, i) => {
    const before = direction(line[Math.max(0, i - 1)], line[Math.max(1, i)]);
    const after = direction(line[Math.min(line.length - 2, i)], line[Math.min(line.length - 1, i + 1)]);
    const [x, y] = [before[0] + after[0], before[1] + after[1]];
    const l = Math.hypot(x, y);
    if (l < 0.5) return [-after[1], after[0]];
    const scale = 1 / Math.max(0.6, (x * after[0] + y * after[1]) / l) / l;
    return [-y * scale, x * scale];
  });
}

/** One vertex list for all ribbons, see RIBBON_FLOATS; triangles, in the order in which the style draws its layers. */
export function buildRibbons(ribbons: Ribbon[], lines: StyleLines): Float32Array {
  const byLayer = new Map<number, number[]>();
  for (const { points, looks, reach = 0, routes, facing } of ribbons) {
    /** How much the line rises per metre at each point, the same for the stretches that meet there. */
    const rises = points.map((_, i) => {
      const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(points.length - 1, i + 1)]];
      return facing ? (b.base + b.offset - a.base - a.offset) / (b.at - a.at || 1) : 0;
    });
    for (let i = 1; i < points.length; i++) {
      const look = looks[i - 1];
      if (!look) continue;
      for (const line of routes ? lines.routesOf(look) : lines.linesOf(look)) {
        const order = lines.orderOf(line);
        let out = byLayer.get(order);
        if (!out) byLayer.set(order, (out = []));
        const [a, b] = [i - 1, i];
        for (const [j, s] of [
          [a, -1],
          [a, 1],
          [b, 1],
          [a, -1],
          [b, 1],
          [b, -1],
        ] as const) {
          const p = points[j];
          out.push(p.x, p.y, p.base, p.offset, p.side[0], p.side[1], p.at, s, line, facing ? -1 : reach, rises[j], routes ? 1 : 0);
        }
      }
    }
  }
  const sorted = [...byLayer].sort(([a], [b]) => a - b).map(([, vertices]) => vertices);
  const out = new Float32Array(sorted.reduce((sum, v) => sum + v.length, 0));
  let n = 0;
  for (const vertices of sorted) {
    out.set(vertices, n);
    n += vertices.length;
  }
  return out;
}

/** A line of the tiles as it was before it became part of a whole one. */
export interface LookPiece extends Look {
  points: Point[];
  kind: string;
}
/** Tiles round the lines, and joining moves their ends a little (m). */
const ON_LINE_M = 3;
const CELL_M = 24;

/**
 * What the tiles say of each stretch of a line that was joined from `pieces`; a stretch beyond them, such as the approach
 * to a bridge, looks like the one next to it, but has the routes of the `ground` it runs along: they may turn off there.
 */
export function looksAlong(pieces: LookPiece[], ground: LookPiece[] = []) {
  const on = lookup(pieces);
  const under = lookup(ground);
  return (kind: string, points: { x: number; y: number }[], family = kind): (Look | undefined)[] => {
    const own = on(kind, points);
    const looks: (Look | undefined)[] = [...own];
    for (let i = 1; i < looks.length; i++) looks[i] ??= looks[i - 1];
    for (let i = looks.length - 2; i >= 0; i--) looks[i] ??= looks[i + 1];
    if (!ground.length || own.every(Boolean)) return looks;
    const below = under(family, points);
    return looks.map((look, i) => (look && !own[i] && below[i] ? withRoutesOf(look, below[i]) : look));
  };
}

/** Finds the piece of a kind that each stretch of a line lies on. */
function lookup(pieces: LookPiece[]) {
  const segments = new Grid<{ a: Point; b: Point; piece: LookPiece }>(CELL_M);
  for (const piece of pieces)
    for (let i = 1; i < piece.points.length; i++) {
      const [p, q] = [piece.points[i - 1], piece.points[i]];
      const n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / CELL_M));
      const on = (k: number): Point => [p[0] + ((q[0] - p[0]) * k) / n, p[1] + ((q[1] - p[1]) * k) / n];
      for (let k = 0; k < n; k++) {
        const [a, b] = [on(k), on(k + 1)];
        segments.add((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { a, b, piece });
      }
    }
  return (kind: string, points: { x: number; y: number }[]): (LookPiece | undefined)[] =>
    points.slice(1).map((q, i) => {
      const middle: Point = [(points[i].x + q.x) / 2, (points[i].y + q.y) / 2];
      let best: LookPiece | undefined;
      let least = ON_LINE_M;
      for (const { a, b, piece } of segments.near(...middle)) {
        if (piece.kind !== kind) continue;
        const { d } = closest(middle, a, b);
        if (d < least) [best, least] = [piece, d];
      }
      return best;
    });
}
