import { MercatorCoordinate } from "maplibre-gl";
import type {
  CustomLayerInterface,
  CustomRenderMethodInput,
  FilterSpecification,
  GeoJSONSource,
  LayerSpecification,
  LineLayerSpecification,
  Map as MaplibreMap,
  MapSourceDataEvent,
} from "maplibre-gl";
import type { Point } from "../bridges/types";
import { onceDrawn } from "../groundLines";
import { linesOf, matrixAround } from "../MeshLayer";
import { RibbonRenderer } from "../RibbonRenderer";
import { buildRibbons, sidesOf, StyleLines, type Ribbon } from "../styleLines";
import { boxOf, OnDecks, type Box, type DeckCourse, type Placed } from "./onDecks";

/** Key in the `metadata` of a layer of the app that marks its lines to go over the bridges. */
export const ON_BRIDGES_METADATA_KEY = "maptoolkit:on-bridges";
/** A copy has the id of its layer with this behind it, like those of `split`. */
const COPY = ":bridges_3d";

/** As MercatorCoordinate.fromLngLat, without an object per point. */
const toMercator = ([lng, lat]: number[]): Point => [
  (180 + lng) / 360,
  (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360,
];

/** What makes a layer invisible that still answers queryRenderedFeatures; no app writes a 0 like this. */
const HIDDEN = ["literal", 0];
const isHidden = (value: unknown) => JSON.stringify(value) === JSON.stringify(HIDDEN);
const OPACITIES: Record<string, string[]> = { line: ["line-opacity"], symbol: ["icon-opacity", "text-opacity"] };

/** On a narrow bridge the parapet in front would hide most of a line: it shows through what is so near (m). */
const PARAPET_M = 3;

/** The property that tells the lines of several sources apart. */
const FROM = "scene3d_from";

type Feature = Extract<Parameters<GeoJSONSource["setData"]>[0], { type: "Feature" }>;
type Spec = Omit<LineLayerSpecification, "type" | "paint" | "metadata"> & {
  type: string;
  paint: Record<string, unknown>;
  metadata?: Record<string, unknown>;
};
/** What the map gives of a layer; `serialize` is there in MapLibre, but not in its types. */
type MapLayer = { id: string; type: string; source?: string; metadata?: unknown; serialize?: () => LayerSpecification };

const isMarked = (layer: MapLayer | undefined) =>
  !!layer && !!OPACITIES[layer.type] && (layer.metadata as Record<string, unknown> | undefined)?.[ON_BRIDGES_METADATA_KEY] === true;

/** Whether the app has marked any layer. */
export const hasAppLines = (map: MaplibreMap) => map.getLayersOrder().some((id) => isMarked(map.getLayer(id) as unknown as MapLayer | undefined));

/** A line in mercator, and the box around it. */
interface Line {
  points: Point[];
  box: Box;
}

/** The decks as they are on the map, in metres around a point, and what of the lines lies on them. */
interface Frame {
  origin: MercatorCoordinate;
  toLocal: (p: Point) => Point;
  toLngLat: (p: Point) => number[];
  onDecks: OnDecks;
  placed: Map<Line, Placed | undefined>;
}

/** A source of the app with marked layers. */
interface AppSource {
  features: Feature[];
  /** The lines of each feature. */
  lines: Line[][];
  /** Counts the data the source has had. */
  version: number;
  /** What its copy shows; undefined while it has none: as long as nothing lies on a bridge, the app's layers stay as they are. */
  shown?: string;
  /** Whether the copy has been drawn once, so that the app's layers can go. */
  drawn: boolean;
  stopWaiting?: () => void;
}

export interface AppLinesOptions {
  /** Prefix of the ids the control adds. */
  prefix: string;
  /** The decks that are on the map now, in mercator. */
  decks: () => DeckCourse[];
  /** The ways on the ground, in degrees. */
  ways: () => number[][][];
  /** Syntax of filters from before expressions, which cannot be combined with one. */
  isLegacyFilter: (filter: unknown) => boolean;
}

/**
 * Lines of the app, such as a route, on the decks of the bridges. The app marks their layers; this draws what runs along
 * a deck on top of it, as the layer draws it, and leaves the rest to a copy of the layer on a source of its own. The
 * app's layer turns invisible, its source stays as it is.
 */
export class AppLines implements CustomLayerInterface {
  readonly type = "custom" as const;
  readonly renderingMode = "3d" as const;
  readonly id: string;
  private map?: MaplibreMap;
  private renderer?: RibbonRenderer;
  private origin = new MercatorCoordinate(0, 0);
  private readonly sources = new Map<string, AppSource>();
  /** The marked layers as the app has them, in the order of the map, and as JSON. */
  private specs: Spec[] = [];
  private key = "";
  /** The app's own opacities of the layers that are invisible, by layer and property. */
  private readonly own = new Map<string, unknown>();
  /** The copies that are there, as JSON. */
  private readonly copies = new Map<string, string>();

  constructor(private readonly options: AppLinesOptions) {
    this.id = `${options.prefix}app_lines`;
  }

  onAdd(map: MaplibreMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    this.map = map;
    this.renderer = new RibbonRenderer(gl as WebGL2RenderingContext, this.id);
    map.on("sourcedata", this.onSourceData);
    this.sync();
  }

  onRemove(map: MaplibreMap) {
    map.off("sourcedata", this.onSourceData);
    for (const source of this.sources.values()) source.stopWaiting?.();
    this.renderer?.remove();
    this.map = this.renderer = undefined;
  }

  render(_gl: WebGLRenderingContext | WebGL2RenderingContext, args: CustomRenderMethodInput) {
    const { map } = this;
    if (!map) return;
    this.renderer?.draw({
      matrix: matrixAround(this.origin, args.defaultProjectionData.mainMatrix as unknown as ArrayLike<number>),
      exaggeration: map.getTerrain()?.exaggeration ?? 1,
      zoom: map.getZoom(),
      latitude: this.origin.toLngLat().lat,
      globalState: map.getGlobalState?.() ?? {},
      opacity: 1,
      buried: false,
      through: PARAPET_M,
    });
  }

  private copyId(source: string) {
    return `${this.options.prefix}app_lines:${source}`;
  }

  private onSourceData = (e: MapSourceDataEvent) => {
    if (this.sources.has(e.sourceId) && e.sourceDataType === "content") this.read(e.sourceId);
  };

  /** The marked layers with their own opacities. */
  private marked(): Spec[] {
    const map = this.map!;
    return map.getLayersOrder().flatMap((id): Spec[] => {
      const layer = map.getLayer(id) as unknown as MapLayer | undefined;
      if (!layer || !isMarked(layer)) return [];
      const { type, source = "" } = layer;
      if (id.endsWith(COPY) || (map.getSource(source) as { type?: string } | undefined)?.type !== "geojson") return [];
      const spec = (layer.serialize?.() ?? layer) as Spec;
      // Not drawn on the decks, so it has to stay on the ground.
      if (spec.paint?.["line-pattern"] || spec.paint?.["line-gradient"] || this.options.isLegacyFilter(spec.filter)) return [];
      const paint = { ...spec.paint };
      for (const property of OPACITIES[type]) {
        const key = `${id}|${property}`;
        if (!isHidden(paint[property])) {
          this.own.set(key, paint[property]);
          continue;
        }
        const own = this.own.get(key);
        if (own === undefined) delete paint[property];
        else paint[property] = own;
      }
      return [{ ...spec, paint }];
    });
  }

  /** After a change of the style: the app may have added, changed or removed layers. */
  sync() {
    const { map } = this;
    if (!map) return;
    const specs = this.marked();
    if (!specs.length && !this.sources.size) return;
    const wanted = new Set(specs.map(({ source }) => source));
    for (const spec of this.specs) if (!specs.some(({ id }) => id === spec.id)) this.release(spec);
    for (const [id, source] of this.sources) if (!wanted.has(id)) this.drop(id, source);
    const key = JSON.stringify(specs);
    const changed = key !== this.key;
    this.specs = specs;
    this.key = key;
    for (const id of wanted) {
      const known = this.sources.get(id);
      // A new style has the app's layers again, but not our copies.
      if (known && (known.shown === undefined || map.getSource(this.copyId(id)))) continue;
      known?.stopWaiting?.();
      this.sources.set(id, { features: [], lines: [], version: 0, drawn: false });
      this.read(id);
    }
    this.syncCopies();
    if (changed) this.place();
  }

  /** The data of a source; the app may have handed it over as a URL. */
  private read(id: string) {
    const source = this.map?.getSource(id) as GeoJSONSource | undefined;
    const entry = this.sources.get(id);
    if (!source?.getData || !entry) return;
    const version = ++entry.version;
    void source.getData().then((data) => {
      if (this.sources.get(id) !== entry || entry.version !== version) return;
      entry.features =
        data.type === "FeatureCollection" ? data.features : data.type === "Feature" ? [data] : [{ type: "Feature", properties: {}, geometry: data }];
      entry.lines = entry.features.map(({ geometry }) =>
        geometry
          ? linesOf(geometry as never).map((line) => {
              const points = line.map(toMercator);
              return { points, box: boxOf(points) };
            })
          : [],
      );
      this.place();
    });
  }

  private frame?: Frame;
  /** Other decks are on the map, or another terrain. */
  renew() {
    this.frame = undefined;
    this.place();
  }

  private frameOf(map: MaplibreMap): Frame {
    const origin = MercatorCoordinate.fromLngLat(map.getCenter());
    const scale = origin.meterInMercatorCoordinateUnits();
    const toLocal = ([x, y]: Point): Point => [(x - origin.x) / scale, (origin.y - y) / scale];
    const toLngLat = ([x, y]: Point) => new MercatorCoordinate(origin.x + x * scale, origin.y - y * scale).toLngLat().toArray();
    const decks = this.options.decks().map((deck): DeckCourse => ({
      ...deck,
      points: deck.points.map((p) => {
        const [x, y] = toLocal([p.x, p.y]);
        return { ...p, x, y };
      }),
    }));
    const ways = () => this.options.ways().map((line) => line.map((p) => toLocal(toMercator(p))));
    const onDecks = new OnDecks(decks, ways, map.getTerrain()?.exaggeration ?? 1);
    return { origin, toLocal, toLngLat, onDecks, placed: new Map() };
  }

  private placeLine({ onDecks, toLocal, placed }: Frame, line: Line): Placed | undefined {
    if (placed.has(line)) return placed.get(line);
    const [x0, y0, x1, y1] = line.box;
    const [a, b] = [toLocal([x0, y1]), toLocal([x1, y0])];
    const { box } = onDecks;
    // Most of a long tour is nowhere near a bridge.
    const isNear = a[0] <= box[2] && b[0] >= box[0] && a[1] <= box[3] && b[1] >= box[1];
    const parts = isNear ? onDecks.place(line.points.map(toLocal)) : undefined;
    placed.set(line, parts);
    return parts;
  }

  private placing = false;
  /** Work out what lies on the decks, before the next frame: several changes at once are one. */
  place() {
    if (this.placing) return;
    this.placing = true;
    queueMicrotask(() => {
      this.placing = false;
      if (this.map && this.sources.size) this.placeNow(this.map);
    });
  }

  private placeNow(map: MaplibreMap) {
    const frame = (this.frame ??= this.frameOf(map));
    const tileZoom = Math.floor(map.getZoom());
    const ribbons: Ribbon[] = [];
    for (const [id, source] of this.sources) {
      const cuts: unknown[] = [];
      const features = source.features.map((feature, i): Feature => {
        const placed = source.lines[i].map((line) => this.placeLine(frame, line));
        if (!placed.some(Boolean)) return feature;
        const lines = linesOf(feature.geometry as never);
        const look = { properties: { ...feature.properties, [FROM]: id }, tileZoom };
        const coordinates = placed.flatMap((parts, k) => {
          if (!parts) return [lines[k]];
          for (const points of parts.lifted) {
            const sides = sidesOf(points);
            ribbons.push({ points: points.map((p, j) => ({ ...p, side: sides[j] })), looks: points.slice(1).map(() => look) });
            cuts.push([i, k, Math.round(points[0].at), Math.round(points[points.length - 1].at)]);
          }
          return parts.rest.map((part) => part.map((p) => (typeof p === "number" ? lines[k][p] : frame.toLngLat(p))));
        });
        return { ...feature, geometry: { type: "MultiLineString", coordinates } };
      });
      if (!cuts.length && source.shown === undefined) continue;
      const shown = `${source.version}|${JSON.stringify(cuts)}`;
      if (shown === source.shown) continue;
      source.shown = shown;
      this.show(map, id, source, features);
    }
    this.syncCopies();
    const lines = new StyleLines(
      this.specs.flatMap((spec): LineLayerSpecification[] => {
        if (spec.type !== "line") return [];
        const from = ["==", ["get", FROM], spec.source];
        return [{ ...spec, type: "line", filter: (spec.filter ? ["all", spec.filter, from] : from) as unknown as FilterSpecification }];
      }),
      map.getGlobalState?.() ?? {},
    );
    this.origin = frame.origin;
    this.renderer?.set(buildRibbons(ribbons, lines), lines);
    map.triggerRepaint();
  }

  /** What stays on the ground goes into a source of its own. */
  private show(map: MaplibreMap, id: string, source: AppSource, features: Feature[]) {
    const copy = this.copyId(id);
    const data = { type: "FeatureCollection" as const, features };
    source.stopWaiting?.();
    source.stopWaiting = onceDrawn(map, copy, () => {
      if (source.drawn) return;
      source.drawn = true;
      this.syncCopies();
    });
    const known = map.getSource(copy) as GeoJSONSource | undefined;
    if (known) void known.setData(data);
    else if (map.getSource(id)) map.addSource(copy, { ...(map.getStyle().sources[id] as object), type: "geojson", data });
  }

  /** A copy right above each marked layer whose source has one; the layer itself goes once the copy is drawn. */
  private syncCopies() {
    const map = this.map!;
    const wanted = new Set<string>();
    for (const spec of this.specs) {
      const source = this.sources.get(spec.source);
      if (source?.shown === undefined || !map.getSource(this.copyId(spec.source))) continue;
      const id = `${spec.id}${COPY}`;
      wanted.add(id);
      const metadata = { ...spec.metadata };
      delete metadata[ON_BRIDGES_METADATA_KEY];
      const copy = { ...spec, id, source: this.copyId(spec.source), metadata } as unknown as LayerSpecification;
      const json = JSON.stringify(copy);
      const order = map.getLayersOrder();
      const above = order[order.indexOf(spec.id) + 1];
      if (above !== id || this.copies.get(id) !== json) {
        this.copies.set(id, json);
        if (map.getLayer(id)) map.removeLayer(id);
        map.addLayer(copy, above === id ? order[order.indexOf(id) + 1] : above);
      }
      if (source.drawn) this.setOpacities(spec, () => HIDDEN);
    }
    for (const id of this.copies.keys()) if (!wanted.has(id)) this.removeCopy(id);
  }

  private setOpacities({ id, type }: Spec, valueOf: (property: string) => unknown) {
    const map = this.map!;
    for (const property of OPACITIES[type]) {
      const value = valueOf(property);
      if (JSON.stringify(map.getPaintProperty(id, property as never)) !== JSON.stringify(value)) map.setPaintProperty(id, property as never, value as never);
    }
  }

  private removeCopy(id: string) {
    if (this.map!.getLayer(id)) this.map!.removeLayer(id);
    this.copies.delete(id);
  }

  /** No layer of a source is marked any more. */
  private drop(id: string, source: AppSource) {
    const map = this.map!;
    source.stopWaiting?.();
    this.sources.delete(id);
    if (map.getSource(this.copyId(id))) map.removeSource(this.copyId(id));
  }

  /** A layer as the app had it, if it is still there. */
  private release({ id, type }: Spec) {
    const map = this.map!;
    this.removeCopy(`${id}${COPY}`);
    if (!map.getLayer(id)) return;
    for (const property of OPACITIES[type])
      if (isHidden(map.getPaintProperty(id, property as never))) map.setPaintProperty(id, property as never, this.own.get(`${id}|${property}`) as never);
  }

  /** Take everything back; only while the style is there. */
  restoreAll() {
    if (!this.map) return;
    for (const spec of this.specs) this.release(spec);
    for (const [id, source] of this.sources) this.drop(id, source);
    this.specs = [];
    this.key = "";
  }
}
