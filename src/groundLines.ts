import type { GeoJSONSource, LineLayerSpecification, Map as MaplibreMap, MapSourceDataEvent, SymbolLayerSpecification } from "maplibre-gl";
import { closest, Grid, type Bridge, type Station } from "./bridges/network";
import type { Point } from "./bridges/types";
import { keepForLabels } from "./groundTextures";
import { isRouteLayer } from "./styleLines";

/** What of a way on the ground lies this close (m) to a deck and in its direction (cosine) is the same way. */
const ON_WAY_M = 1.6;
const ALONG = 0.9;
/** Less than this (m) left of a line is a scrap at a joint. */
const SCRAP_M = 1.5;
const CELL_M = 24;
/** A deck this far (m) above the ground shows the way under it as a second one. Up to there the two lie on each other. */
const APART_M = 0.4;

/** ... and only from this distance (m) on it goes: before that it closes the joint between the deck and the ground. */
const JOINT_M = 0.3;

/** The filters of the layers may ask for the zoom. */
const MAX_ZOOM = 24;

/** Whether the ground's line of a feature is replaced by what {@link GroundLines} draws of it. */
const STATE = "scene3d_cut";
/** Counts how often our own lines have changed, see {@link onceDrawn}. */
const DRAWN = "scene3d_drawn";

/** The features whose lines a deck takes over in part, and what the ground keeps of them. */
export interface GroundCut {
  ids: (number | string)[];
  /** What the tiles say of them, also of those nothing is left of. */
  properties: Record<string, unknown>[];
  features: { type: "Feature"; properties: Record<string, unknown>; geometry: { type: "MultiLineString"; coordinates: number[][][] } }[];
}
export const NO_CUT: GroundCut = { ids: [], properties: [], features: [] };

/** The stretches of the decks beyond their bridges that leave the ground, from the abutments on. */
export function overhangs(bridges: Bridge[], exaggeration: number): Point[][] {
  return bridges.flatMap(({ stations, approach, abutment, length }) =>
    ([0, 1] as const).flatMap((end) => {
      if (!abutment[end] || !approach[end]) return [];
      const on = stations.filter(({ at }) => (end ? length - at : at) <= approach[end] + 0.5);
      if (end) on.reverse(); // from the abutment on
      const gaps = on.map((s) => gapOf(s, exaggeration));
      if (on.length < 2 || !gaps.some((gap) => gap > APART_M)) return [];
      const first = gaps.findIndex((gap) => gap > JOINT_M);
      const points = on.slice(first).map(({ x, y }): Point => [x, y]);
      if (first > 0) {
        const [a, b] = [on[first - 1], on[first]];
        const t = Math.max(0, JOINT_M - gaps[first - 1]) / (gaps[first] - gaps[first - 1]);
        points.unshift([a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t]);
      }
      return points.length > 1 ? [points] : [];
    }),
  );
}

/** How far (m) a deck is above the ground. */
const gapOf = ({ base, camber, ground }: Station, exaggeration: number) => (base - ground) * exaggeration + camber;

/** The stretches of a way on a landmark, and of its way down to the ground, that are above the ground. */
export function above(stations: Station[], exaggeration: number): Point[][] {
  const out: Point[][] = [];
  let run: Point[] | undefined;
  stations.forEach((b, i) => {
    if (!i) return;
    const a = stations[i - 1];
    const [from, to] = [gapOf(a, exaggeration) - JOINT_M, gapOf(b, exaggeration) - JOINT_M];
    const at = (t: number): Point => [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t];
    if (from <= 0 && to <= 0) return void (run = undefined);
    const t = from / (from - to);
    if (!run) out.push((run = [from > 0 ? [a.x, a.y] : at(t)]));
    run.push(to > 0 ? [b.x, b.y] : at(t));
    if (to <= 0) run = undefined;
  });
  return out;
}

/** Finds the stretches of lines that run along one of `spans`, `onWay` metres beside it at most. */
export function cutter(spans: Point[][], onWay = ON_WAY_M): (line: Point[]) => { rest: Point[][]; cut: boolean } {
  const cell = Math.max(CELL_M, onWay * 4);
  const scrap = Math.max(SCRAP_M, onWay);
  const segments = new Grid<{ a: Point; b: Point }>(cell);
  for (const span of spans)
    for (let i = 1; i < span.length; i++) {
      const [p, q] = [span[i - 1], span[i]];
      const n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / (cell / 2)));
      const on = (k: number): Point => [p[0] + ((q[0] - p[0]) * k) / n, p[1] + ((q[1] - p[1]) * k) / n];
      for (let k = 0; k < n; k++) {
        const [a, b] = [on(k), on(k + 1)];
        segments.add((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { a, b });
      }
    }
  return (line) => {
    const rest: Point[][] = [];
    let run: Point[] | undefined;
    let cut = false;
    /** The parts of a segment that go, as fractions of it. */
    const gone: [number, number][] = [];
    const end = () => {
      if (run && run.length > 1) rest.push(run);
      run = undefined;
    };
    for (let i = 1; i < line.length; i++) {
      // Asked for tens of thousands of segments, so nothing is made here that need not be.
      const p = line[i - 1];
      const q = line[i];
      const dx = q[0] - p[0];
      const dy = q[1] - p[1];
      const d = Math.sqrt(dx * dx + dy * dy);
      if (!d) continue;
      gone.length = 0;
      const least = onWay * d;
      const n = Math.max(1, Math.ceil(d / cell));
      for (let k = 0; k < n; k++) {
        const near = segments.near(p[0] + (dx * (k + 0.5)) / n, p[1] + (dy * (k + 0.5)) / n);
        for (let j = 0; j < near.length; j++) {
          const { a, b } = near[j];
          // Most are beside the line with both ends: the cheapest question first.
          const beside = dx * (a[1] - p[1]) - dy * (a[0] - p[0]);
          const still = dx * (b[1] - p[1]) - dy * (b[0] - p[0]);
          if ((beside >= least && still >= least) || (beside <= -least && still <= -least)) continue;
          const ex = b[0] - a[0];
          const ey = b[1] - a[1];
          if (Math.abs(dx * ex + dy * ey) < ALONG * d * Math.sqrt(ex * ex + ey * ey)) continue;
          const s = ((a[0] - p[0]) * dx + (a[1] - p[1]) * dy) / (d * d);
          const e = ((b[0] - p[0]) * dx + (b[1] - p[1]) * dy) / (d * d);
          const from = Math.max(0, Math.min(s, e));
          const to = Math.min(1, Math.max(s, e));
          if (from >= to) continue;
          let known: [number, number] | undefined;
          for (const g of gone) if (from <= g[1] && to >= g[0]) known = g;
          if (known && from >= known[0] && to <= known[1]) continue;
          const middle = (from + to) / 2;
          if (closest([p[0] + dx * middle, p[1] + dy * middle], a, b).d >= onWay) continue;
          if (!known) gone.push([from, to]);
          else {
            known[0] = Math.min(known[0], from);
            known[1] = Math.max(known[1], to);
          }
        }
      }
      if (!gone.length) {
        run ??= [p];
        run.push(q);
        continue;
      }
      gone.sort((x, y) => x[0] - y[0]);
      const at = (t: number): Point => (t <= 0 ? p : t >= 1 ? q : [p[0] + dx * t, p[1] + dy * t]);
      let t = 0;
      for (const [from, to] of [...gone, [1, 1]]) {
        if (from > t + 1e-6) {
          run ??= [at(t)];
          run.push(at(from));
        }
        if (to > from) {
          end();
          cut = true;
        }
        t = Math.max(t, to);
      }
    }
    end();
    const lengthOf = (points: Point[]) => points.reduce((sum, b, i) => (i ? sum + Math.hypot(b[0] - points[i - 1][0], b[1] - points[i - 1][1]) : 0), 0);
    return cut ? { rest: rest.filter((points) => lengthOf(points) > scrap), cut } : { rest: [line], cut };
  };
}

/** An opacity that is 0 for the features the ground gives up. The zoom may only be the input of the outermost expression. */
export function unlessCut(opacity: unknown): unknown {
  const zoomed = (v: unknown) => JSON.stringify(v ?? null).includes('["zoom"]');
  if (Array.isArray(opacity) && zoomed(opacity)) {
    const [op, ...rest] = opacity;
    if (op === "step") return [op, rest[0], ...rest.slice(1).map((v, i) => (i % 2 ? v : unlessCut(v)))];
    if (op === "interpolate") return [op, rest[0], rest[1], ...rest.slice(2).map((v, i) => (i % 2 ? unlessCut(v) : v))];
    return undefined;
  }
  // A function of the old kind ({ stops }) has no place inside an expression.
  if (opacity && typeof opacity === "object" && !Array.isArray(opacity)) return undefined;
  return ["case", ["boolean", ["feature-state", STATE], false], 0, opacity ?? 1];
}

/** Calls `done` once the tiles in view show the new data of a GeoJSON source; to be called before that is set. */
export function onceLoaded(map: MaplibreMap, source: string, done: () => void): () => void {
  const stop = () => {
    map.off("sourcedata", onData);
    map.off("idle", look);
  };
  const look = () => {
    if (!map.getSource(source) || !map.isSourceLoaded(source)) return;
    stop();
    done();
  };
  const onData = (e: MapSourceDataEvent) => {
    // "metadata" comes before the tiles are asked for the new lines: they still count as loaded, with the old ones.
    if (e.sourceId === source && e.sourceDataType !== "metadata") look();
  };
  map.on("sourcedata", onData);
  map.on("idle", look);
  return stop;
}

let drawn = 0;
/**
 * Calls `done` once the tiles in view show the new data of a GeoJSON source; to be called before that is set. Gives a
 * function that stops the waiting.
 *
 * With terrain, MapLibre keeps what lies on the ground as textures. When a tile of a source gets new data it drops those
 * the tile lies on, which we leave out as the tiles come one by one (see `keepTextures`), and which misses tiles beyond
 * the source's maxzoom. A feature state, of a feature that does not exist, makes it draw them anew, once.
 */
export function onceDrawn(map: MaplibreMap, source: string, done: () => void): () => void {
  return onceLoaded(map, source, () => {
    map.setFeatureState({ source, id: 0 }, { [DRAWN]: ++drawn });
    done();
  });
}

/** What a layer of the style draws along the lines of the roads. */
export type AlongLayer = LineLayerSpecification | SymbolLayerSpecification;
/** The properties by which all that a layer draws vanishes. */
const opacitiesOf = ({ type, layout }: AlongLayer): string[] =>
  type === "line"
    ? ["line-opacity"]
    : [...(layout && "text-field" in layout ? ["text-opacity"] : []), ...(layout && "icon-image" in layout ? ["icon-opacity"] : [])];

/**
 * Where a deck goes on along the ground beyond its bridge, the way under it would show a second time. A style layer
 * draws a feature of the tiles or it does not, never a part, and the features are long: those that run under a deck
 * become invisible, and copies of the style's layers draw what is left of them. The same goes for the names of roads.
 */
export class GroundLines {
  private wanted: GroundCut = NO_CUT;
  /** The features that are invisible now. */
  private hidden = new Set<number | string>();
  /** The style layers that have a copy. */
  private copied = new Set<string>();
  /** The opacities the style gives its layers, and ours. */
  private opacity = new Map<string, { id: string; property: string; own: unknown; ours: string }>();
  private waiting?: () => void;
  /** Whether something else is wanted since the lines that are on their way. */
  private late = false;

  constructor(
    private readonly map: MaplibreMap,
    private readonly prefix: string,
    private readonly source: string,
    private readonly sourceLayer: string,
    /** The style's layers with the filters they have without us. */
    private readonly styleLayers: () => AlongLayer[],
    /** Which of them draw a feature. */
    private readonly layersOf: (look: { properties: Record<string, unknown>; tileZoom: number }) => string[],
    private readonly name = "ground_lines",
  ) {}

  /** Whether it is about this source layer. */
  reads(source: string, sourceLayer: string) {
    return source === this.source && sourceLayer === this.sourceLayer;
  }

  private get id() {
    return `${this.prefix}${this.name}`;
  }

  private copyOf(id: string) {
    return `${this.id}:${id}`;
  }

  /** The opacity the style gives a layer. */
  ownOpacity(id: string, current: unknown, property = "line-opacity"): unknown {
    const known = this.opacity.get(`${id}|${property}`);
    return known && known.ours === JSON.stringify(current) ? known.own : current;
  }

  /** Whether the ground is drawn anew soon, once all of the new lines are there. */
  isWaiting(source: string): boolean {
    return !!this.waiting && source === this.id;
  }

  /** Whether what is wanted is on the map. */
  get isIdle(): boolean {
    return !this.waiting;
  }

  /** Whether all that was added is still there: a new style takes it away. */
  get intact(): boolean {
    return [...this.opacity.values()].every(
      ({ id, property, ours }) => this.map.getLayer(this.copyOf(id)) && JSON.stringify(this.map.getPaintProperty(id, property as never)) === ours,
    );
  }

  set(cut: GroundCut) {
    this.wanted = cut;
    this.apply();
  }

  /** Show what is wanted; features go and come back once the new lines are there, so that nothing flickers. */
  apply() {
    const { map, wanted } = this;
    if (!wanted.ids.length && !this.hidden.size) return;
    if (!map.getSource(this.id)) {
      map.addSource(this.id, { type: "geojson", data: { type: "FeatureCollection", features: [] }, maxzoom: 15, tolerance: 0 });
    }
    this.copyLayers();
    keepForLabels(map, this.source, this.sourceLayer);
    // While the map loads this comes again and again: what is on its way is shown first, or nothing would be until the last one.
    if (this.waiting) {
      this.late = true;
      return;
    }
    const ids = new Set(wanted.ids);
    // All at once: with every change of a state MapLibre draws the whole ground anew.
    this.waiting = onceDrawn(map, this.id, () => {
      this.waiting = undefined;
      for (const id of [...this.hidden]) if (!ids.has(id)) this.hide(id, false);
      for (const id of ids) if (!this.hidden.has(id)) this.hide(id, true);
      if (!this.late) return;
      this.late = false;
      this.apply();
    });
    (map.getSource(this.id) as GeoJSONSource).setData({ type: "FeatureCollection", features: wanted.features } as never);
  }

  private hide(id: number | string, hidden: boolean) {
    const target = { source: this.source, sourceLayer: this.sourceLayer, id };
    if (hidden) {
      this.hidden.add(id);
      this.map.setFeatureState(target, { [STATE]: true });
    } else {
      this.hidden.delete(id);
      if (this.map.getSource(this.source)) this.map.removeFeatureState(target, STATE);
    }
  }

  /**
   * Copies of the layers that draw the features, right above them. Only of these: where the source changes from one layer
   * to the next, MapLibre masks every tile anew. They stay when other features come.
   */
  private copyLayers() {
    const { map } = this;
    const drawn = new Set<string>();
    for (const properties of this.wanted.properties)
      for (let tileZoom = 0; tileZoom <= MAX_ZOOM; tileZoom++) for (const id of this.layersOf({ properties, tileZoom })) drawn.add(id);
    if ([...drawn].every((id) => this.copied.has(id))) return;
    const order = map.getLayersOrder();
    for (const layer of this.styleLayers()) {
      if (!drawn.has(layer.id) || this.copied.has(layer.id)) continue;
      this.copied.add(layer.id);
      const paint = (layer.paint ?? {}) as Record<string, unknown>;
      const opacities = opacitiesOf(layer).map((property) => ({ id: layer.id, property, own: paint[property], ours: unlessCut(paint[property]) }));
      if (opacities.some(({ ours }) => ours === undefined)) continue;
      const copy = { ...layer, id: this.copyOf(layer.id), source: this.id } as LineLayerSpecification;
      delete copy["source-layer"];
      if (!copy.filter) delete copy.filter;
      // The round end of a wide route would lie across its road, where that goes over onto the deck.
      if (layer.type === "line" && isRouteLayer(layer)) copy.layout = { ...layer.layout, "line-cap": "butt" };
      map.addLayer(copy, order[order.indexOf(layer.id) + 1]);
      for (const { id, property, own, ours } of opacities) {
        map.setPaintProperty(id, property as never, ours as never);
        this.opacity.set(`${id}|${property}`, { id, property, own, ours: JSON.stringify(ours) });
      }
    }
  }

  /** The style is gone, and with it all that was added. */
  stop() {
    this.waiting?.();
    this.waiting = undefined;
    this.late = false;
  }

  /** Take everything back; the next `apply` starts anew. */
  remove() {
    const { map } = this;
    this.stop();
    for (const id of [...this.hidden]) this.hide(id, false);
    for (const { id, property, own, ours } of this.opacity.values())
      if (map.getLayer(id) && JSON.stringify(map.getPaintProperty(id, property as never)) === ours) map.setPaintProperty(id, property as never, own as never);
    for (const id of this.copied) if (map.getLayer(this.copyOf(id))) map.removeLayer(this.copyOf(id));
    this.opacity.clear();
    this.copied.clear();
    if (map.getSource(this.id)) map.removeSource(this.id);
  }
}
