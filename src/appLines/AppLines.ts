import { createExpression } from "@maplibre/maplibre-gl-style-spec";
import { MercatorCoordinate } from "maplibre-gl";
import type {
  CustomLayerInterface,
  CustomRenderMethodInput,
  FilterSpecification,
  GeoJSONSource,
  GeoJSONSourceSpecification,
  LayerSpecification,
  LineLayerSpecification,
  Map as MaplibreMap,
  MapSourceDataEvent,
} from "maplibre-gl";
import { DENSEST_ZOOM, LABEL_HEIGHT, LABEL_ZOOM, metresOf } from "../bridges/labels";
import type { Point } from "../bridges/types";
import { viewAround } from "../globe";
import { onceDrawn } from "../groundLines";
import { linesOf } from "../MeshLayer";
import { groundOf, RibbonRenderer, type RibbonDraw } from "../RibbonRenderer";
import { buildRibbons, idInTile, sidesOf, StyleLines, type Ribbon } from "../styleLines";
import { symbolsOn } from "./symbols";
import { boxOf, OnDecks, type Box, type DeckCourse, type LiftedPoint, type Placed } from "./onDecks";

/** Key in the `metadata` of a layer of the app that marks its lines to go over the bridges. */
export const ON_BRIDGES_METADATA_KEY = "maptoolkit:on-bridges";
/** A copy has the id of its layer with this behind it, like those of `split`. */
const COPY = ":bridges_3d";
/** ... and that of its symbols on the decks with this behind it. */
const RAISED = `${COPY}:raised`;
/** The properties that tell for which layer a symbol is, and the id of its line. */
const FOR = "scene3d_layer";
const ID = "scene3d_id";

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

/** The terrain has settled when it has not changed for this long (ms). */
const SETTLE_MS = 200;

/** Tiles of this zoom are exact enough to tell which deck or tunnel a line runs along ... */
const EXACT_ZOOM = 13;
/** ... and beside the finest there are, only those of so many zooms less matter. */
const COARSER = 2;
/** At that zoom a line in a tunnel may be this far (m) above the terrain that MapLibre draws, near the ends, see TunnelLayer. */
const BELOW_M = 80;

/** The property that tells the lines of several sources apart. */
const FROM = "scene3d_from";

type Feature = Extract<Parameters<GeoJSONSource["setData"]>[0], { type: "Feature" }>;
type Spec = Omit<LineLayerSpecification, "type" | "paint" | "metadata"> & {
  type: string;
  paint: Record<string, unknown>;
  metadata?: Record<string, unknown>;
};
/** Whether a layer puts symbols along lines. */
const isAlong = ({ type, layout }: Spec) =>
  type === "symbol" && ["line", "line-center"].includes(String((layout as Record<string, unknown> | undefined)?.["symbol-placement"]));

/** What the map gives of a layer; `serialize` is there in MapLibre, but not in its types. */
type MapLayer = { id: string; type: string; source?: string; metadata?: unknown; serialize?: () => LayerSpecification };

const isMarked = (layer: MapLayer | undefined) =>
  !!layer && !!OPACITIES[layer.type] && (layer.metadata as Record<string, unknown> | undefined)?.[ON_BRIDGES_METADATA_KEY] === true;

const withoutMark = ({ metadata }: Spec) => {
  const own = { ...metadata };
  delete own[ON_BRIDGES_METADATA_KEY];
  return own;
};

/** The features that the `filter` of a source lets through, as MapLibre asks it: only those of a collection. */
function filtered(data: Extract<Parameters<GeoJSONSource["setData"]>[0], object>, filter: unknown): Feature[] {
  if (data.type === "Feature") return [data];
  if (data.type !== "FeatureCollection") return [{ type: "Feature", properties: {}, geometry: data }];
  if (typeof filter !== "boolean" && !(filter as unknown[] | undefined)?.length) return data.features;
  const { result, value } = createExpression(filter, "filter", { type: "boolean", "property-type": "data-driven" } as never);
  // MapLibre reports it, and has nothing on the map.
  return result === "error" ? [] : data.features.filter((feature: Feature) => value.evaluate({ zoom: 0 } as never, feature as never));
}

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
  /** How many metres a "metre" of this frame is: in coarse tiles lines and tunnels are farther apart, and all that is looked at grows with that. */
  unit: number;
  /** Of what is in tunnels, see `Ribbon`. */
  farther: number;
  toLocal: (p: Point) => Point;
  toLngLat: (p: Point) => number[];
  onDecks: OnDecks;
  placed: Map<Line, Placed | undefined>;
}

/** A source of the app with marked layers. */
interface AppSource {
  features: Feature[];
  /** What the app has given the source beside its data. */
  options: Partial<GeoJSONSourceSpecification>;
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
  /** The decks and tunnels that are on the map now, in mercator. */
  decks: () => DeckCourse[];
  /** The ways on the ground, in degrees. */
  ways: () => number[][][];
  /** Whether the map can put symbols at a height; otherwise there are none on the decks. */
  symbols: boolean;
  /** Syntax of filters from before expressions, which cannot be combined with one. */
  isLegacyFilter: (filter: unknown) => boolean;
}

/**
 * Lines of the app, such as a route, on the decks of the bridges. The app marks their layers; this draws what runs along
 * a deck on top of it, as the layer draws it, and leaves the rest to a copy of the layer on a source of its own. The
 * app's layer turns invisible, its source stays as it is. What goes through a tunnel shines through the ground as the
 * style's lines do there; the layer of the tunnels has to call for it, see {@link AppLines.drawBuried}.
 */
export class AppLines implements CustomLayerInterface {
  readonly type = "custom" as const;
  readonly renderingMode = "3d" as const;
  readonly id: string;
  private map?: MaplibreMap;
  private renderer?: RibbonRenderer;
  private buriedRenderer?: RibbonRenderer;
  private origin = new MercatorCoordinate(0, 0);
  private readonly sources = new Map<string, AppSource>();
  /** The marked layers as the app has them, in the order of the map, and as JSON. */
  private specs: Spec[] = [];
  private key = "";
  /** The app's own opacities of the layers that are invisible, by layer and property. */
  private readonly own = new Map<string, unknown>();
  /** The copies that are there. */
  private readonly copies = new Map<string, LayerSpecification>();

  constructor(private readonly options: AppLinesOptions) {
    this.id = `${options.prefix}app_lines`;
  }

  onAdd(map: MaplibreMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    this.map = map;
    this.renderer = new RibbonRenderer(gl as WebGL2RenderingContext, this.id);
    this.buriedRenderer = new RibbonRenderer(gl as WebGL2RenderingContext, this.id);
    map.on("sourcedata", this.onSourceData);
    this.sync();
  }

  onRemove(map: MaplibreMap) {
    map.off("sourcedata", this.onSourceData);
    clearTimeout(this.settling);
    for (const source of this.sources.values()) source.stopWaiting?.();
    this.renderer?.remove();
    this.buriedRenderer?.remove();
    this.map = this.renderer = this.buriedRenderer = undefined;
  }

  render(_gl: WebGLRenderingContext | WebGL2RenderingContext, args: CustomRenderMethodInput) {
    this.draw(this.renderer, args, { buried: false, through: PARAPET_M });
  }

  /** What is in the tunnels, to draw before all that stands on the ground: it would shine through that as well. */
  drawBuried(args: CustomRenderMethodInput) {
    this.draw(this.buriedRenderer, args, { buried: true });
  }

  private draw(renderer: RibbonRenderer | undefined, args: CustomRenderMethodInput, how: Pick<RibbonDraw, "buried" | "through">) {
    const { map } = this;
    if (!map) return;
    renderer?.draw({
      ...viewAround(this.origin, args.defaultProjectionData),
      exaggeration: map.getTerrain()?.exaggeration ?? 1,
      zoom: map.getZoom(),
      latitude: this.origin.toLngLat().lat,
      globalState: map.getGlobalState?.() ?? {},
      opacity: 1,
      centre: map.getCenterElevation(),
      ground: groundOf(map),
      ...how,
    });
  }

  private get raisedId() {
    return `${this.options.prefix}app_symbols`;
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
    // The app may have put a layer of the same id on another source.
    for (const spec of this.specs) if (!specs.some(({ id, source }) => id === spec.id && source === spec.source)) this.release(spec);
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
      this.sources.set(id, { features: [], options: {}, lines: [], version: 0, drawn: false });
      this.read(id);
    }
    // The map tells of its style while it draws: a layer added right now would be drawn before it has its paint.
    if (changed) this.place();
    else queueMicrotask(() => this.map && this.syncCopies());
  }

  /** The data of a source; the app may have handed it over as a URL. */
  private read(id: string) {
    const source = this.map?.getSource(id) as GeoJSONSource | undefined;
    const entry = this.sources.get(id);
    if (!source?.getData || !entry) return;
    const version = ++entry.version;
    void source.getData().then((data) => {
      if (this.sources.get(id) !== entry || entry.version !== version) return;
      const { filter, ...options } = source.serialize() as GeoJSONSourceSpecification;
      entry.options = options;
      entry.features = filtered(data, filter);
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

  private hadTerrain?: boolean;
  private settling?: ReturnType<typeof setTimeout>;
  /** An app may let the terrain grow frame by frame: the lines go along with the decks, only the symbols wait for its end. */
  onTerrain() {
    const has = !!this.map?.getTerrain();
    clearTimeout(this.settling);
    if (has !== this.hadTerrain) this.renew();
    else this.settling = setTimeout(() => this.renew(), SETTLE_MS);
    this.hadTerrain = has;
  }

  private frame?: Frame;
  /** Other decks are on the map, or another terrain. */
  renew() {
    this.frame = undefined;
    this.place();
  }

  private frameOf(map: MaplibreMap): Frame {
    const origin = MercatorCoordinate.fromLngLat(map.getCenter());
    const all = this.options.decks();
    const finest = Math.max(...all.map(({ zoom }) => zoom ?? EXACT_ZOOM));
    const unit = all.length ? 2 ** Math.max(0, EXACT_ZOOM - finest) : 1;
    const scale = origin.meterInMercatorCoordinateUnits() * unit;
    const toLocal = ([x, y]: Point): Point => [(x - origin.x) / scale, (origin.y - y) / scale];
    const toLngLat = ([x, y]: Point) => new MercatorCoordinate(origin.x + x * scale, origin.y - y * scale).toLngLat().toArray();
    const decks = all
      .filter(({ zoom = finest }) => zoom >= finest - COARSER)
      .map((deck): DeckCourse => ({
        ...deck,
        half: deck.half / unit,
        points: deck.points.map((p) => {
          const [x, y] = toLocal([p.x, p.y]);
          return { x, y, base: p.base / unit, offset: p.offset / unit, ground: p.ground / unit };
        }),
      }));
    const ways = () => this.options.ways().map((line) => line.map((p) => toLocal(toMercator(p))));
    // While the terrain still grows, what will be high up later is already on the decks.
    const onDecks = new OnDecks(decks, ways, Math.max(1, map.getTerrain()?.exaggeration ?? 1));
    return { origin, unit, farther: all.every(({ zoom }) => zoom !== undefined) ? BELOW_M * unit : 0, toLocal, toLngLat, onDecks, placed: new Map() };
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
    const buried: Ribbon[] = [];
    const raised: Feature[] = [];
    const exaggeration = map.getTerrain()?.exaggeration ?? 1;
    const { lat } = map.getCenter();
    const along = this.options.symbols ? this.specs.filter(isAlong) : [];
    for (const [id, source] of this.sources) {
      // Gone with its style, whose successor may still be loading.
      if (!map.getSource(id)) continue;
      const cuts: unknown[] = [];
      const symbols = along
        .filter((spec) => spec.source === id)
        .map(({ id: layer, layout }) => {
          const { "symbol-spacing": spacing, "text-field": text } = (layout ?? {}) as Record<string, unknown>;
          return { layer, step: metresOf(typeof spacing === "number" ? spacing : 250, DENSEST_ZOOM, lat), long: !!text };
        });
      const features = source.features.map((feature, i): Feature => {
        const placed = source.lines[i].map((line) => this.placeLine(frame, line));
        if (!placed.some(Boolean)) return feature;
        const lines = linesOf(feature.geometry as never);
        const { promoteId, generateId } = source.options;
        const featureId = typeof promoteId === "string" ? feature.properties?.[promoteId] : idInTile(generateId ? i : feature.id);
        const look = { properties: { ...feature.properties, [FROM]: id }, tileZoom, id: featureId };
        const coordinates = placed.flatMap((parts, k) => {
          if (!parts) return [lines[k]];
          const { unit, farther } = frame;
          const inMetres = ({ x, y, at, base, offset, ground }: LiftedPoint): LiftedPoint => ({
            x: x * unit,
            y: y * unit,
            at: at * unit,
            base: base * unit,
            offset: offset * unit,
            ground: ground * unit,
          });
          const draw = (to: Ribbon[], points: LiftedPoint[]) => {
            const sides = sidesOf(points);
            const metres = points.map((point, j) => ({ ...inMetres(point), side: sides[j], ...(to !== buried && { ground: undefined }) }));
            to.push({ points: metres, looks: points.slice(1).map(() => look), farther: to === buried ? farther : -farther / 2 });
            cuts.push([i, k, Math.round(points[0].at), Math.round(points[points.length - 1].at)]);
          };
          // The style has no arrows in the tunnels either: the map hides symbols behind the terrain.
          for (const points of parts.buried) draw(buried, points);
          for (const points of parts.lifted) {
            draw(ribbons, points);
            for (const { layer, step, long } of symbols)
              for (const { points: line, height, zoom } of symbolsOn(points.map(inMetres), step, exaggeration, long))
                raised.push({
                  type: "Feature",
                  properties: { ...feature.properties, [FOR]: layer, [ID]: featureId, [LABEL_HEIGHT]: height, [LABEL_ZOOM]: zoom },
                  geometry: { type: "LineString", coordinates: line.map(([x, y]) => frame.toLngLat([x / unit, y / unit])) },
                });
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
    this.raise(map, raised);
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
    this.buriedRenderer?.set(buildRibbons(buried, lines), lines);
    map.triggerRepaint();
  }

  /** What the source of the symbols on the decks has, as JSON. */
  private raised = "[]";
  private raise(map: MaplibreMap, features: Feature[]) {
    const json = JSON.stringify(features);
    const source = map.getSource(this.raisedId) as GeoJSONSource | undefined;
    if (json === this.raised && (source || !features.length)) return;
    this.raised = json;
    const data = { type: "FeatureCollection" as const, features };
    if (source) void source.setData(data);
    // Whole lines in every tile: MapLibre puts a symbol into the middle of what the tile has of a line.
    else map.addSource(this.raisedId, { type: "geojson", data, promoteId: ID, maxzoom: 14, buffer: 512, tolerance: 0 });
  }

  /** A layer for its symbols on the decks, at their height. */
  private raisedLayer(spec: Spec): LayerSpecification {
    const own = { ...(spec.layout as Record<string, unknown> | undefined) };
    delete own["symbol-spacing"];
    const layout: Record<string, unknown> = {
      ...own,
      "symbol-placement": "line-center",
      "symbol-height-anchor": "absolute",
      "symbol-height-offset": ["get", LABEL_HEIGHT],
    };
    // Flat on the deck: text along a line that faces the viewer stays on the ground in MapLibre, whatever its height.
    if (own["text-field"] && own["text-rotation-alignment"] !== "viewport") layout["text-pitch-alignment"] = "map";
    const filter = ["all", ...(spec.filter ? [spec.filter] : []), ["==", ["get", FOR], spec.id], [">=", ["zoom"], ["get", LABEL_ZOOM]]];
    return { ...spec, id: `${spec.id}${RAISED}`, source: this.raisedId, metadata: withoutMark(spec), filter, layout } as unknown as LayerSpecification;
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
    else if (map.getSource(id)) map.addSource(copy, { ...source.options, type: "geojson", data });
  }

  /**
   * A copy right above each marked layer whose source has one; the layer itself goes once the copy is drawn. Its symbols
   * on the decks are above the lines there, or these and the decks would cover them.
   */
  private syncCopies() {
    const map = this.map!;
    const wanted = new Set<string>();
    let below = this.id;
    for (const spec of this.specs) {
      const source = this.sources.get(spec.source);
      if (source?.shown === undefined || !map.getSource(this.copyId(spec.source))) continue;
      const id = `${spec.id}${COPY}`;
      wanted.add(id);
      this.addCopy({ ...spec, id, source: this.copyId(spec.source), metadata: withoutMark(spec) } as unknown as LayerSpecification, spec.id);
      if (isAlong(spec) && map.getSource(this.raisedId)) {
        const layer = this.raisedLayer(spec);
        wanted.add(layer.id);
        this.addCopy(layer, below);
        below = layer.id;
      }
      if (source.drawn) this.setOpacities(spec, () => HIDDEN);
    }
    for (const id of this.copies.keys()) if (!wanted.has(id)) this.removeCopy(id);
    if (below === this.id) this.dropRaised();
  }

  /**
   * Add a layer right above another one, or again if it has changed or is elsewhere. Another paint is set on the layer
   * that is there: the app may animate it, and a new layer makes the map load the tiles of the source again.
   */
  private addCopy(copy: LayerSpecification, below: string) {
    const map = this.map!;
    const { id } = copy;
    const known = this.copies.get(id);
    const order = map.getLayersOrder();
    const above = order[order.indexOf(below) + 1];
    this.copies.set(id, copy);
    if (above === id && known && JSON.stringify({ ...known, paint: 0 }) === JSON.stringify({ ...copy, paint: 0 })) {
      const [before, after] = [known, copy].map(({ paint }) => (paint ?? {}) as Record<string, unknown>);
      for (const property of new Set([...Object.keys(before), ...Object.keys(after)]))
        if (JSON.stringify(before[property]) !== JSON.stringify(after[property])) map.setPaintProperty(id, property as never, after[property] as never);
      return;
    }
    if (map.getLayer(id)) map.removeLayer(id);
    map.addLayer(copy, above === id ? order[order.indexOf(id) + 1] : above);
  }

  private dropRaised() {
    if (this.map!.getSource(this.raisedId)) this.map!.removeSource(this.raisedId);
    this.raised = "[]";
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
    this.removeCopy(`${id}${RAISED}`);
    if (!map.getLayer(id)) return;
    for (const property of OPACITIES[type])
      if (isHidden(map.getPaintProperty(id, property as never))) map.setPaintProperty(id, property as never, this.own.get(`${id}|${property}`) as never);
  }

  /** Take everything back; only while the style is there. */
  restoreAll() {
    if (!this.map) return;
    for (const spec of this.specs) this.release(spec);
    for (const [id, source] of this.sources) this.drop(id, source);
    this.dropRaised();
    this.specs = [];
    this.key = "";
  }
}
