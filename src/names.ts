import type { FilterSpecification } from "maplibre-gl";
import type { Cutter, Scope, TileFeature } from "./MeshLayer";
import { LABEL_HEIGHT, LABEL_KIND, metresOf, SPACING_PX, stretches, type DeckLabels, type LabelLine, type LabelSegments } from "./bridges/labels";
import { Grid } from "./bridges/network";
import type { Point } from "./bridges/types";
import { cutter, NO_CUT, type GroundCut } from "./groundLines";
import type { Steps } from "./mesh";
import { EXTENT } from "./tunnels/coarse";

/** What the lines are that carry the names: it decides whether they shine through the ground. */
export type NameSort = "tunnels" | "bridges" | "lifts";

/** Properties of the features of {@link NameLabels}, beside those of the tiles and {@link LABEL_HEIGHT}, {@link LABEL_KIND}. */
export const NAME_SORT = "scene3d_sort";
/** The source layer the symbol comes from. */
export const NAME_LAYER = "scene3d_layer";
/** The zooms at which it shows, from one on and below another; `first`: it shows from there on, however far apart a layer has its symbols. */
export const NAME_FROM = "scene3d_from";
export const NAME_TO = "scene3d_to";
export const NAME_FIRST = "scene3d_first";

/** A line in the air or under the ground that a road's names and shields belong to. */
export interface NameCourse {
  /** The `type` of its features. */
  type: string;
  /** Zoom of the coarsest tile it is from. */
  zoom: number;
  /** With the heights (m) of the line as they are drawn. */
  points: { x: number; y: number; height: number }[];
  /** How far (m) it gets from the ground, if that matters. */
  apart?: number;
}

/** For the layers that draw what the ground keeps: some of it has zooms. */
export const NAME_ZOOMS = [
  "all",
  [">=", ["zoom"], ["coalesce", ["get", NAME_FROM], 0]],
  ["<", ["zoom"], ["coalesce", ["get", NAME_TO], 99]],
] as unknown as FilterSpecification;

/** What it asks the tiles for. */
export interface NameTiles {
  sourceLayer: string;
  query: (filter: FilterSpecification, sourceLayer?: string, anyZoom?: boolean) => TileFeature[];
  cut: Cutter;
  /** The length (m) of a tile's side at a zoom. */
  tileM: (zoom: number) => number;
}

/** Lines of tiles from this zoom on are as good as exact, and from the other one on those of the names as well. */
const EXACT_ZOOM = 14;
const NAMES_EXACT_ZOOM = 15;
/** There a name has the course of its road up to this distance (m); in coarser tiles up to this one (units of the tile): names are simplified more than the roads. */
const ON_LINE_M = 2.5;
const NAME_UNITS = 15;
/**
 * A name of the ground need not end over a passage that is shorter than this (m) and closer to the ground than the second
 * one (m), as long as that is only a few pixels: up to this zoom. The third (m) is never more than that.
 */
const LONG_M = 100;
const DEEP_M = 12;
const FLAT_M = 1.5;
const SHORT_ZOOM = 15;
/** So little (m) a name needs of a line to be that of it. */
const LEAST_ON_M = 20;
/** See {@link sparse}. */
const SPARSE_M = 0.15;
/** Size (m) of the cells in which it looks for the lines, at {@link EXACT_ZOOM}. */
const CELL_M = 24;
/** From this zoom on symbols are as close as they get; those of coarse tiles so many zooms past that of the tile. */
const DENSEST_ZOOM = 18;
const PAST_TILE = 1;
/** A name needs a line so long (px), and a shield. */
const NAME_PX = 150;
const ICON_PX = 40;
/** A name may take so much (px) of the line to each side. */
const NAME_REACH_PX = 250;
/** How far (px) a name moves aside if something is in its way: so little that there is never room for two of them. */
const NAME_ASIDE_PX = 35;
/** On a short line a shield is here, beside the name. */
const ICON_AT = 0.12;
/** The line of a name has a point every so many px. */
const POINT_PX = 12;
/** How much (px) of the line a shield or an arrow needs for its direction. */
const ICON_REACH_PX = 12;
/** Heights below this are of terrain that has not loaded. */
const UNKNOWN_M = -9e3;
/** Names hidden at most: a feature that has a tunnel has one in all tiles, so they are kept in mind. */
const HIDDEN_MAX = 5000;
const FOREVER = 99;
/** Lines in one step. */
const AT_ONCE = 200;

const LINES = ["==", ["geometry-type"], "LineString"] as unknown as FilterSpecification;
const rounded = (degrees: number) => Math.round(degrees * 1e7) / 1e7;
const lengthOf = (points: Point[]) => points.reduce((sum, p, i) => (i ? sum + Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) : 0), 0);

/** Tells whether something is the same as before, in one number: comparing all of it as text took longer than making it. */
class Digest {
  private a = 0xdeadbeef;
  private b = 0x41c6ce57;
  number(n: number) {
    // Whole numbers up to 53 bits.
    const v = Math.round(n * 1e7);
    this.mix(v | 0);
    this.mix(Math.floor(v / 4294967296));
  }
  text(s: string) {
    for (let i = 0; i < s.length; i++) this.mix(s.charCodeAt(i));
  }
  private mix(v: number) {
    this.a = Math.imul(this.a ^ v, 2654435761);
    this.b = Math.imul(this.b ^ v, 1597334677);
    this.a ^= this.b >>> 15;
    this.b ^= this.a >>> 13;
  }
  get value() {
    return (this.b >>> 11) * 4294967296 + (this.a >>> 0);
  }
}

/** A feature in its tile. */
const keyOf = ({ id, tile }: TileFeature) => `${id}@${tile?.z}/${tile?.x}/${tile?.y}`;

/** What the ground keeps of a feature, and what up to {@link SHORT_ZOOM} if that is something else. */
interface Rest {
  all: number[][][];
  early?: number[][][];
}

interface Taken {
  /** In mercator. */
  spans: { type: string; zoom: number; short: boolean; line: Point[] }[];
  labels: DeckLabels["features"];
  /** Of the labels. */
  digest: Digest;
  /** What the ground keeps of the features (see {@link keyOf}) that run along the lines. */
  rests: Map<string, Rest>;
  /** By text and zoom, in the middle of which stretches there are symbols already. */
  places: Map<string, Point[]>;
}

type CoursePoint = NameCourse["points"][number] & { at: number };

/** With its points closer to each other, and how far (m) each is from the start. */
function dense(points: NameCourse["points"], step: number): CoursePoint[] {
  const out: CoursePoint[] = points.length ? [{ ...points[0], at: 0 }] : [];
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    if (!d) continue;
    const { at } = out[out.length - 1];
    const n = Math.max(1, Math.ceil(d / step));
    for (let k = 1; k <= n; k++) out.push({ ...between(a, b, k / n), at: at + (d * k) / n });
  }
  return out;
}

const between = (a: NameCourse["points"][number], b: NameCourse["points"][number], t: number) => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
  height: a.height + (b.height - a.height) * t,
});

/** Without the points (x, y, height in m) that lie so well on the line between others that nobody sees it: every one costs time on the map. */
export function sparse(points: NameCourse["points"]): NameCourse["points"] {
  const keep = new Set([0, points.length - 1]);
  const todo = [[0, points.length - 1]];
  for (let next = todo.pop(); next; next = todo.pop()) {
    const [from, to] = next;
    const [a, b] = [points[from], points[to]];
    const [dx, dy, dh] = [b.x - a.x, b.y - a.y, b.height - a.height];
    const l2 = dx * dx + dy * dy + dh * dh;
    let [most, at] = [SPARSE_M ** 2, 0];
    for (let i = from + 1; i < to; i++) {
      const [x, y, h] = [points[i].x - a.x, points[i].y - a.y, points[i].height - a.height];
      const t = l2 ? Math.max(0, Math.min(1, (x * dx + y * dy + h * dh) / l2)) : 0;
      const d = (x - t * dx) ** 2 + (y - t * dy) ** 2 + (h - t * dh) ** 2;
      if (d > most) [most, at] = [d, i];
    }
    if (!at) continue;
    keep.add(at);
    todo.push([from, at], [at, to]);
  }
  return points.filter((_, i) => keep.has(i));
}

/**
 * Names, shields and arrows of the tunnels, of the bridges that are only lines, and of the lifts: MapLibre puts them on
 * the terrain, above or below the line they belong to. A name's line in the tiles does not end at a tunnel, so the
 * features that have one become invisible, the ground keeps what is left of them, and the line gets symbols of its own.
 */
export class Names {
  private readonly taken = new Map<string, Taken>();
  private readonly hidden = new Set<number | string>();
  private key = "";
  private lastCut = 0;
  private lastLabels = "";

  constructor(
    readonly labelLayer: string,
    private readonly onNames: (names: { cut?: GroundCut; labels?: DeckLabels }) => void,
  ) {}

  /** How far (m) the lines of tiles of a zoom may be apart and still be the same. */
  private off(zoom: number, tileM: NameTiles["tileM"]) {
    return zoom >= NAMES_EXACT_ZOOM ? ON_LINE_M : Math.max(ON_LINE_M, (NAME_UNITS * tileM(zoom)) / EXTENT);
  }

  /** Works out the symbols of a layer's lines after a build; `roads` are lines of the tiles that carry arrows. */
  *build(layer: string, sort: NameSort, all: NameCourse[], roads: LabelLine[], scope: Scope, tiles: NameTiles): Steps<void> {
    const shorts = new Set<NameCourse>();
    const courses = all.filter((course) => {
      const { points, zoom, apart = Infinity } = course;
      if (!points.every(({ height }) => height > UNKNOWN_M)) return false;
      if (apart >= DEEP_M || lengthOf(points.map(({ x, y }) => [x, y])) >= LONG_M) return true;
      // Coarser tiles are only seen from farther away.
      if (apart < FLAT_M || zoom < EXACT_ZOOM) return false;
      shorts.add(course);
      return true;
    });
    const taken: Taken = {
      spans: courses.map((course) => ({
        type: course.type,
        zoom: Math.min(course.zoom, EXACT_ZOOM),
        short: shorts.has(course),
        line: course.points.map(({ x, y }) => scope.toMercator([x, y])),
      })),
      labels: [],
      digest: new Digest(),
      rests: new Map(),
      places: new Map(),
    };
    this.taken.set(layer, taken);
    if (!courses.length) return;
    const found: { line: LabelLine; zoom: number }[] = roads.map((line) => ({ line, zoom: NAMES_EXACT_ZOOM }));
    const without = this.cutters(taken.spans, scope, tiles);
    let n = 0;
    for (const feature of tiles.query(LINES, this.labelLayer, true)) {
      if (++n % AT_ONCE === 0) yield;
      const { id } = feature;
      // What cannot be taken off the ground would show twice.
      if (id === undefined) continue;
      const properties: Record<string, unknown> = feature.properties ?? {};
      const zoom = feature.tile?.z ?? NAMES_EXACT_ZOOM;
      const lines = tiles.cut(feature).map(({ points }) => points);
      const rests = lines.map((points) => without(feature, points));
      if (!lines.some((points, i) => rests[i][0] !== points && lengthOf(points) - rests[i].reduce((sum, p) => sum + lengthOf(p), 0) > LEAST_ON_M)) continue;
      taken.rests.set(keyOf(feature), this.restOf(feature, lines, without, scope, shorts.size > 0));
      if (this.hidden.size > HIDDEN_MAX) this.hidden.clear();
      this.hidden.add(id);
      const { name, ref } = properties;
      if (name || ref)
        for (const points of lines) found.push({ line: { points, properties, sourceLayer: this.labelLayer, name: !!name, symbols: !!ref }, zoom });
    }
    yield;
    for (const zoom of new Set(courses.map((c) => Math.min(c.zoom, EXACT_ZOOM)))) {
      const near = found.filter((f) => f.zoom >= zoom);
      const lines = near.map(({ line }) => line);
      const coarsest = zoom < EXACT_ZOOM ? zoom : near.reduce((least, f) => Math.min(least, f.zoom), NAMES_EXACT_ZOOM);
      const own = courses.filter((c) => Math.min(c.zoom, EXACT_ZOOM) === zoom);
      yield* this.label(sort, own, shorts, lines, zoom, this.off(coarsest, tiles.tileM), scope, taken);
      yield;
    }
  }

  private *label(
    sort: NameSort,
    courses: NameCourse[],
    shorts: Set<NameCourse>,
    lines: LabelLine[],
    zoom: number,
    off: number,
    { map, toLngLat }: Scope,
    { labels, digest, places }: Taken,
  ): Steps<void> {
    const cell = CELL_M * 2 ** (EXACT_ZOOM - zoom);
    const { lat } = map.getCenter();
    const metres = (px: number, at: number) => metresOf(px, at, lat);
    const densest = zoom < EXACT_ZOOM ? zoom + PAST_TILE : DENSEST_ZOOM;
    const zoomFor = (length: number, px: number) => Math.min(densest, Math.max(0, Math.ceil(Math.log2(metres(px, 0) / length))));

    const segments: LabelSegments = new Grid(cell);
    const keys = new Map<string, number>();
    const texts = new Map<LabelLine, string>();
    for (const line of lines) {
      const text = line.sourceLayer + JSON.stringify(line.properties);
      const key = keys.get(text) ?? keys.size;
      keys.set(text, key);
      texts.set(line, text);
      for (let i = 1; i < line.points.length; i++) {
        const [a, b] = [line.points[i - 1], line.points[i]];
        const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / cell));
        const on = (k: number): Point => [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
        for (let k = 0; k < n; k++) {
          const [p, q] = [on(k), on(k + 1)];
          segments.add((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, { a: p, b: q, line, key });
        }
      }
    }
    yield;

    for (const [n, course] of courses.entries()) {
      const { type, points } = course;
      const soonest = shorts.has(course) ? SHORT_ZOOM : 0;
      if (n % AT_ONCE === AT_ONCE - 1) yield;
      const stations = dense(points, cell);
      let i = 1;
      const place = (at: number) => {
        while (i > 1 && stations[i - 1].at >= at) i--;
        while (i < stations.length - 1 && stations[i].at < at) i++;
        const [a, b] = [stations[i - 1], stations[i]];
        return between(a, b, Math.min(1, Math.max(0, (at - a.at) / (b.at - a.at || 1))));
      };
      for (const { line, reversed, from, to } of stretches(stations, type, segments, undefined, off, 3)) {
        const [start, end] = [stations[from].at, stations[to].at];
        const length = end - start;
        const coordinate = ({ x, y, height }: NameCourse["points"][number]) => {
          const { lng, lat } = toLngLat([x, y]);
          return [rounded(lng), rounded(lat), Math.round(height * 10) / 10];
        };
        /** A line of its own for a symbol at each `origin` plus or minus any number of steps, which has the symbol in its middle. */
        const spread = (kind: "name" | "icon", zoom: number, isFirst: boolean, origin: number, reach: number, asides = [0]) => {
          const step = metres(SPACING_PX, zoom);
          const zooms = { [NAME_FROM]: zoom, [NAME_TO]: zoom === densest ? FOREVER : zoom + 1, ...(isFirst && { [NAME_FIRST]: 1 }) };
          const point = metres(POINT_PX, zoom);
          const text = texts.get(line)!;
          const key = `${kind}|${zoom}|${text}`;
          const taken = places.get(key) ?? [];
          places.set(key, taken);
          for (let middle = origin - Math.floor((origin - start) / step) * step; middle <= end; middle += step) {
            const { x, y } = place(middle);
            // The other tube has the same, and so have the next tracks.
            if (taken.some((p) => Math.hypot(p[0] - x, p[1] - y) < step / 2)) continue;
            taken.push([x, y]);
            for (const aside of asides) {
              const at = middle + aside;
              const half = Math.min(reach, at - start, end - at);
              if (half < 0.5) continue;
              const n = kind === "name" ? Math.max(1, Math.ceil(half / point)) : 1;
              // With their heights: the text goes up and down with its line, see LineHeights.
              const all = Array.from({ length: 2 * n + 1 }, (_, k) => place(at + (half * (k - n)) / n));
              const on = sparse(all).map(coordinate);
              digest.text(text);
              digest.number(zoom);
              digest.number(+reversed);
              for (const point of on) for (const v of point) digest.number(v);
              labels.push({
                type: "Feature",
                properties: {
                  ...line.properties,
                  [NAME_SORT]: sort,
                  [NAME_LAYER]: line.sourceLayer,
                  [LABEL_KIND]: kind,
                  [LABEL_HEIGHT]: coordinate(all[n])[2],
                  ...zooms,
                },
                geometry: { type: "LineString", coordinates: reversed ? on.reverse() : on },
              });
            }
          }
        };
        // MapLibre would spread them along a line by itself, but for a shield or an arrow it knows one height only, that of
        // its feature, and it takes no care that names and shields keep out of each other's way.
        const middle = (start + end) / 2;
        if (line.name) {
          const least = Math.max(soonest, zoomFor(length, NAME_PX));
          for (let z = least; z <= densest; z++) {
            const aside = Math.min(metres(NAME_ASIDE_PX, z), (length - metres(NAME_PX, z)) / 2);
            spread("name", z, z === least, middle, metres(NAME_REACH_PX, z), [0, aside, -aside]);
          }
        }
        if (line.symbols) {
          const least = Math.max(soonest, zoomFor(length, ICON_PX));
          for (let z = least; z <= densest; z++) {
            const step = metres(SPACING_PX, z);
            spread("icon", z, z === least, length > step ? middle + step / 2 : start + length * ICON_AT, metres(ICON_REACH_PX, z));
          }
        }
      }
    }
  }

  /** What is left of the lines of a feature without the stretches along these spans. */
  private cutters(spans: Taken["spans"], { fromMercator }: Scope, { tileM }: NameTiles) {
    const known = new Map<string, ReturnType<typeof cutter>>();
    const groups = new Map<string, Taken["spans"]>();
    for (const span of spans) {
      const key = `${span.type}|${span.zoom}|${+span.short}`;
      const group = groups.get(key);
      if (group) group.push(span);
      else groups.set(key, [span]);
    }
    return ({ properties, tile }: TileFeature, line: Point[], early = false): Point[][] => {
      let rest = [line];
      for (const [key, group] of groups) {
        const [{ type, zoom, short }] = group;
        if (short && early) continue;
        if (properties?.type !== undefined && properties.type !== type) continue;
        const coarser = Math.min(zoom < EXACT_ZOOM ? zoom : NAMES_EXACT_ZOOM, tile?.z ?? NAMES_EXACT_ZOOM);
        let cut = known.get(`${key}|${coarser}`);
        if (!cut) {
          cut = cutter(
            group.map(({ line }) => line.map(fromMercator)),
            this.off(coarser, tileM),
          );
          known.set(`${key}|${coarser}`, cut);
        }
        rest = rest.flatMap((points) => cut(points).rest);
      }
      return rest;
    };
  }

  private restOf(feature: TileFeature, lines: Point[][], without: ReturnType<Names["cutters"]>, scope: Scope, hasShort: boolean): Rest {
    const rest = (early: boolean) =>
      this.toCoordinates(
        lines.flatMap((points) => without(feature, points, early)),
        scope,
      );
    const all = rest(false);
    if (!hasShort) return { all };
    const early = rest(true);
    return JSON.stringify(all) === JSON.stringify(early) ? { all } : { all, early };
  }

  private toCoordinates(lines: Point[][], { toLngLat }: Scope) {
    return lines.map((line) => line.map((p) => toLngLat(p).toArray().map(rounded)));
  }

  /** After every build and whenever other tiles have loaded: what the ground keeps of the names. */
  settle(built: boolean, scope: Scope, tiles: NameTiles) {
    const now = scope.flat ? [] : [...this.taken.values()];
    const ids = scope.flat ? [] : [...this.hidden];
    if (built) {
      const digest = now.map(({ labels, digest }) => (labels.length ? digest.value : "")).join("");
      if (digest !== this.lastLabels) this.onNames({ labels: { type: "FeatureCollection", features: now.flatMap(({ labels }) => labels) } });
      this.lastLabels = digest;
    }
    if (!ids.length && !this.key) return;
    const features = ids.length ? tiles.query(["in", ["id"], ["literal", ids]] as never, this.labelLayer, true) : [];
    const keys = features.map(keyOf);
    const key = keys.join();
    if (!built && key === this.key) return;
    this.key = key;
    let without: ReturnType<Names["cutters"]> | undefined;
    const digest = new Digest();
    const cut: GroundCut = {
      ids: [...new Set(features.map(({ id }) => id!))],
      properties: features.map(({ properties }) => ({ ...properties })),
      features: [],
    };
    features.forEach((feature, i) => {
      const cuts = now.filter(({ rests }) => rests.has(keys[i]));
      let rest = cuts[0]?.rests.get(keys[i]);
      if (!rest || cuts.length > 1) {
        // Of a tile that has come since the build, or along lines of several layers.
        without ??= this.cutters(
          now.flatMap(({ spans }) => spans),
          scope,
          tiles,
        );
        const lines = tiles.cut(feature).map(({ points }) => points);
        rest = this.restOf(
          feature,
          lines,
          without,
          scope,
          now.some(({ spans }) => spans.some(({ short }) => short)),
        );
      }
      digest.text(keys[i]);
      const { all, early } = rest;
      const add = (coordinates: number[][][], band?: Record<string, number>) => {
        digest.number(coordinates.length);
        for (const line of coordinates) for (const point of line) for (const v of point) digest.number(v);
        if (coordinates.length)
          cut.features.push({ type: "Feature", properties: { ...cut.properties[i], ...band }, geometry: { type: "MultiLineString", coordinates } });
      };
      if (early) add(early, { [NAME_TO]: SHORT_ZOOM });
      add(all, early && { [NAME_FROM]: SHORT_ZOOM });
    });
    const { value } = digest;
    if (value === this.lastCut) return;
    this.lastCut = value;
    this.onNames({ cut: features.length ? cut : NO_CUT });
  }
}
