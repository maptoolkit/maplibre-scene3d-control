import { featureFilter, normalizePropertyExpression, type StylePropertySpecification } from "@maplibre/maplibre-gl-style-spec";
import type { LineLayerSpecification } from "maplibre-gl";
import { closest, Grid } from "./bridges/network";
import type { Point } from "./bridges/types";
import { finish, type Steps } from "./mesh";

/** What a style says of a feature: its properties and the zoom of its tile. */
export interface Look {
  properties: Record<string, unknown>;
  tileZoom: number;
  /** What `["id"]` gives; the features of the tiles go without. */
  id?: string | number;
}

/** The id a feature has in a tile, where it is a number. Filters read this one, the paint a promoted id as it is. */
export const idInTile = (id: unknown) => (typeof id === "string" ? parseInt(id, 10) : typeof id === "number" ? id : undefined);

/** Floats per line in the table of {@link StyleLines.table}: four texels of four. */
export const TEXELS = 4;
/** Numbers of a `line-dasharray` that are drawn; two dashes and two gaps. */
const DASHES = 4;
/** Metres per pixel at zoom 0 on the equator. */
const EQUATOR_PX = 40075016.686 / 512;
const metresPerPixel = (zoom: number, latitude: number) => (EQUATOR_PX * Math.cos((latitude * Math.PI) / 180)) / 2 ** zoom;
/** A line with this share of blur is a shadow or a glow; the lines of routes have soft edges with less. */
const GLOW = 0.2;
const isGlow = (blur: number, width: number) => blur > width * GLOW;

interface Evaluate {
  (zoom: number, feature: Pick<Look, "id" | "properties">, globalState: Record<string, unknown>): unknown;
  /** Whether it depends on both the zoom and the feature: MapLibre then takes the zoom of the tile, up to one more. */
  byTile?: boolean;
}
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
  const evaluate: Evaluate = (zoom, { id, properties }, globalState) =>
    expression.evaluate({ zoom, globalState } as never, { type: LINE_STRING, id, properties } as never, {});
  evaluate.byTile = (expression as { kind?: string }).kind === "composite";
  return evaluate;
}

interface Drawn {
  id: string;
  matches: (look: Look) => boolean;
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
  /** What to draw: a layer with the properties of a feature. The order is that of their first use, not of the style. */
  private readonly entries: { layer: number; look: Look }[] = [];
  /** Whether the layers read the id of a feature. */
  private readonly usesId: boolean;
  /** Whether the values change with the map's global state. */
  readonly usesState: boolean;
  /** Whether any layer draws routes or cycle lanes. */
  readonly hasRoutes: boolean;

  constructor(
    readonly spec: LineLayerSpecification[],
    readonly globalState: Record<string, unknown> = {},
  ) {
    const keys = new Set<string>();
    const drawn = spec.filter(({ paint, layout }) => layout?.visibility !== "none" && !paint?.["line-pattern"] && !paint?.["line-gradient"]);
    this.hasRoutes = drawn.some(isRouteLayer);
    const json = JSON.stringify(drawn);
    this.usesState = json.includes('"global-state"');
    this.usesId = json.includes('["id"]');
    this.layers = drawn.map(({ id, filter, paint = {}, layout = {}, minzoom = 0, maxzoom = 25 }) => {
      for (const value of [filter, ...Object.values(paint), layout["line-cap"]]) keysOf(value, keys);
      const compiled = featureFilter(filter as never, "filter");
      return {
        id,
        matches: ({ properties, tileZoom, id }) =>
          compiled.filter({ zoom: tileZoom, globalState: this.globalState } as never, { type: LINE_STRING, id: idInTile(id), properties } as never),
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
    const key = JSON.stringify([look.tileZoom, this.usesId ? (look.id ?? null) : null, ...this.keys.map((k) => look.properties[k] ?? null)]);
    let lines = this.known.get(key);
    if (!lines) {
      lines = [];
      for (let layer = 0; layer < this.layers.length; layer++) if (this.layers[layer].matches(look)) lines.push(this.entries.push({ layer, look }) - 1);
      this.known.set(key, lines);
    }
    return lines;
  }

  /** How far (m) the lines of a feature reach to each side of it, without shadows and glows; with `tileZoom` as MapLibre draws them on the ground in a tile of that zoom. */
  reachOf(look: Look, zoom: number, latitude: number, globalState = this.globalState, tileZoom?: number): number {
    return Math.max(0, ...this.linesOf(look).map((line) => this.edgeOf(line, zoom, latitude, globalState, tileZoom)));
  }

  private edgeOf(line: number, zoom: number, latitude: number, globalState: Record<string, unknown>, tileZoom = zoom): number {
    const { layer, look } = this.entries[line];
    const { evaluate, minzoom, maxzoom } = this.layers[layer];
    if (zoom < minzoom || zoom >= maxzoom) return 0;
    const inTile = Math.max(tileZoom, Math.min(tileZoom + 1, zoom));
    const value = (name: Name) => evaluate[name](evaluate[name].byTile ? inTile : zoom, look, globalState);
    const number = (name: Name) => Number(value(name) ?? 0);
    const width = number("line-width");
    const color = value("line-color") as Color | undefined;
    if (!(width > 0) || !color?.a || !(number("line-opacity") > 0) || isGlow(number("line-blur"), width)) return 0;
    const gap = number("line-gap-width") / 2;
    return ((gap > 0 ? gap + width : width / 2) + Math.abs(number("line-offset"))) * metresPerPixel(zoom, latitude);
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

  /** The rows from one on, and the way to give them to lines of the same layers in another thread. */
  rowsFrom(row: number): { layer: number; look: Look }[] {
    return this.entries.slice(row);
  }
  addRows(rows: { layer: number; look: Look }[]) {
    this.entries.push(...rows);
  }

  /**
   * How every row looks at a zoom, lengths in metres on the ground: premultiplied colour | outer edge, inner edge (a gap),
   * blur, offset | dashes and gaps in turn | sum of these, 1 for round caps, 1 for a shadow or glow that is mostly blur.
   */
  table(zoom: number, latitude: number, globalState = this.globalState): Float32Array {
    const out = new Float32Array(this.entries.length * TEXELS * 4);
    const metres = metresPerPixel(zoom, latitude);
    this.entries.forEach(({ layer, look }, i) => {
      const { evaluate, minzoom, maxzoom } = this.layers[layer];
      if (zoom < minzoom || zoom >= maxzoom) return;
      const value = (name: Name, at = zoom) => evaluate[name](at, look, globalState);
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
      out[row + 14] = isGlow(blur, width) ? 1 : 0;
    });
    return out;
  }
}

/** Floats per vertex of a ribbon: x, y, base, offset | to the side (2), along, side (±1) | row, reach, rise or `farther`, 1 on a deck as wide as the lines or below 0 how deep it is. */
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
  /** Of what lies deep under the ground: how high that is there. A line is drawn as wide as it would be up on it. */
  ground?: number;
}
export interface Ribbon {
  points: RibbonPoint[];
  /** What is drawn from a point to the next. */
  looks: (Look | undefined)[];
  /** On a deck: how far (m) to each side of the middle. Shadows and glows of the style are left out there. */
  reach?: number;
  /** On a deck that is as wide as the lines: only shadows and glows are left out. */
  whole?: boolean;
  /** How much farther away (m) its depth is than its place: under the ground, where the terrain is too coarse to tell. A line that is `facing` can only be nearer. */
  farther?: number;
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

/** A line may be this far (m) from the height of a station that is left out. */
const LEVEL_M = 0.1;
/** ... and this far from that of the ground: from there comes only how wide it is. */
const GROUND_M = 25;
/** The stations that a line needs: where it bends, up or to the side, or looks different; if it `isDeep`, also where the ground above does. */
export function bendsOf<S extends { x: number; y: number; at: number; base: number; ground: number }>(
  stations: S[],
  looks: Look[],
  isDeep = false,
): { stations: S[]; looks: Look[] } {
  const kept = [stations[0]];
  const of: Look[] = [];
  for (let i = 1; i < stations.length; i++) {
    const [a, b, c] = [kept[kept.length - 1], stations[i], stations[i + 1]];
    if (c && looks[i] === looks[i - 1]) {
      const t = (b.at - a.at) / (c.at - a.at || 1);
      const off = (key: "x" | "y" | "base" | "ground") => Math.abs(a[key] + (c[key] - a[key]) * t - b[key]);
      if (off("x") < LEVEL_M && off("y") < LEVEL_M && off("base") < LEVEL_M && (!isDeep || off("ground") < GROUND_M)) continue;
    }
    kept.push(b);
    of.push(looks[i - 1]);
  }
  return { stations: kept, looks: of };
}

/** The vertices of {@link ribbonSteps}, in one go. */
export const buildRibbons = (ribbons: Ribbon[], lines: StyleLines): Float32Array => finish(ribbonSteps(ribbons, lines));

/** So many stretches of ribbons are built at a time. */
const STEP_STRETCHES = 5000;
/** One vertex list for all ribbons, see RIBBON_FLOATS; triangles, in the order in which the style draws its layers. */
export function* ribbonSteps(ribbons: Ribbon[], lines: StyleLines): Steps<Float32Array> {
  /** By layer: which stretch of which ribbon, and the row it is drawn with. */
  const byLayer = new Map<number, number[]>();
  /** How much the line rises per metre at each point, the same for the stretches that meet there. */
  const rises = ribbons.map(({ points, facing }) =>
    points.map((_, i) => {
      const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(points.length - 1, i + 1)]];
      return facing ? (b.base + b.offset - a.base - a.offset) / (b.at - a.at || 1) : 0;
    }),
  );
  let stretches = 0;
  let asked = 0;
  for (const [r, { points, looks }] of ribbons.entries()) {
    if (stretches - asked > STEP_STRETCHES) {
      asked = stretches;
      yield;
    }
    let last: Look | undefined;
    let rows: number[] = [];
    for (let i = 1; i < points.length; i++) {
      const look = looks[i - 1];
      if (!look) continue;
      if (look !== last) rows = lines.linesOf((last = look));
      for (const line of rows) {
        const order = lines.orderOf(line);
        let found = byLayer.get(order);
        if (!found) byLayer.set(order, (found = []));
        found.push(r, i, line);
        stretches++;
      }
    }
  }
  yield;
  const out = new Float32Array(stretches * 6 * RIBBON_FLOATS);
  let n = 0;
  let built = 0;
  for (const [, found] of [...byLayer].sort(([a], [b]) => a - b))
    for (let k = 0; k < found.length; k += 3) {
      if (++built % STEP_STRETCHES === 0) yield;
      const [r, i, line] = [found[k], found[k + 1], found[k + 2]];
      const { points, reach = 0, whole, facing, farther = 0 } = ribbons[r];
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
        out[n++] = p.x;
        out[n++] = p.y;
        out[n++] = p.base;
        out[n++] = p.offset;
        out[n++] = p.side[0];
        out[n++] = p.side[1];
        out[n++] = p.at;
        out[n++] = s;
        out[n++] = line;
        out[n++] = facing ? farther - 1 : reach;
        out[n++] = facing ? rises[r][j] : farther;
        out[n++] = whole ? 1 : p.ground === undefined ? 0 : Math.min(0, p.base - p.ground);
      }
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
/** Cosine of the angle up to which a piece runs along a line. Beyond it, it only crosses: the ramp above the motorway. */
const ALONG = 0.95;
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
        if (d >= least) continue;
        const [x, y, u, v] = [b[0] - a[0], b[1] - a[1], q.x - points[i].x, q.y - points[i].y];
        if (Math.abs(x * u + y * v) >= ALONG * Math.hypot(x, y) * Math.hypot(u, v)) [best, least] = [piece, d];
      }
      return best;
    });
}
