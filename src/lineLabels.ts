import type { GeoJSONSource, Map as MaplibreMap, SymbolLayerSpecification } from "maplibre-gl";
import { MercatorCoordinate } from "./mercator";
import { onceLoaded } from "./groundLines";
import { LABEL_HEIGHT, LABEL_KIND, type DeckLabels } from "./bridges/labels";
import { NAME_FIRST, NAME_FROM, NAME_LAYER, NAME_SORT, NAME_TO, type NameSort } from "./names";

/** What {@link Names} adds to the properties of the tiles. */
const OURS = new Set([NAME_SORT, NAME_LAYER, NAME_FROM, NAME_TO, NAME_FIRST, LABEL_KIND, LABEL_HEIGHT]);
const SORTS: readonly NameSort[] = ["tunnels", "bridges", "lifts"];

/** The tile of a symbol, as MapLibre names it. */
interface TileID {
  key: string;
  wrap: number;
  canonical: { z: number; x: number; y: number };
}
type Elevation = (tile: TileID, x: number, y: number, extent?: number) => number;
/** What of MapLibre's inner parts {@link liftSymbols} needs. */
interface Inner {
  painter?: { renderLayer?: (...args: unknown[]) => void; context?: { gl?: WebGL2RenderingContext } };
  terrain?: { _fboDepthTexture?: unknown; getElevation?: Elevation };
  style?: { tileManagers?: Record<string, { getTileByID?: (key: string) => { tileID: TileID } | undefined }> };
}
const TILE_EXTENT = 8192;

/** Whether this version of MapLibre is built so that {@link liftSymbols} works. */
export function canLiftSymbols(map: MaplibreMap): boolean {
  const { painter, style } = map as unknown as Inner;
  return typeof painter?.renderLayer === "function" && !!style?.tileManagers;
}

type Projected = { point: { x: number; y: number }; signedDistanceFromCamera: number; isOccluded: boolean };
type Project = (...args: unknown[]) => Projected;
interface Transform {
  projectTileCoordinates?: Project;
  _globeness?: number;
  _mercatorTransform?: { projectTileCoordinates: Project };
  _verticalPerspectiveTransform?: { projectTileCoordinates: Project };
}
/** The kinds of transforms that {@link blendProjection} has changed, how many times, and what they did before. */
const blended = new Map<Transform, { own: Project; ours: Project; count: number }>();

/**
 * Between zoom 11 and 12 MapLibre turns the globe into a flat map: its shaders draw what lies between the two. Text along
 * lines is laid out on the CPU, though, and there it counts as a globe until the end, whose camera does not go up with the
 * terrain: with terrain all names are off their roads and rivers, by a hundred pixels in the Alps. This has them projected
 * as the shaders do. Transforms are copied for the placement, so it is up to all of a kind. Gives a function that takes it back.
 */
export function blendProjection(transform: object): (() => void) | undefined {
  const { _mercatorTransform, _verticalPerspectiveTransform } = transform as Transform;
  const kind = Object.getPrototypeOf(transform) as Transform;
  const own = kind.projectTileCoordinates;
  if (!_mercatorTransform || !_verticalPerspectiveTransform || !own) return undefined;
  let change = blended.get(kind);
  if (!change) {
    const ours = function (this: Transform, ...args: unknown[]) {
      const t = this._globeness ?? 1;
      if (!(t > 0 && t < 1) || !this._mercatorTransform || !this._verticalPerspectiveTransform) return own.apply(this, args);
      const [flat, globe] = [this._mercatorTransform, this._verticalPerspectiveTransform].map((of) => of.projectTileCoordinates(...args));
      const [f, g] = [flat.signedDistanceFromCamera * (1 - t), globe.signedDistanceFromCamera * t];
      const { point } = globe;
      point.x = (flat.point.x * f + point.x * g) / (f + g);
      point.y = (flat.point.y * f + point.y * g) / (f + g);
      return { point, signedDistanceFromCamera: f + g, isOccluded: globe.isOccluded };
    };
    kind.projectTileCoordinates = ours;
    blended.set(kind, (change = { own, ours, count: 0 }));
  }
  change.count++;
  const { ours } = change;
  return () => {
    if (--change.count) return;
    blended.delete(kind);
    if (kind.projectTileCoordinates === ours) kind.projectTileCoordinates = change.own;
  };
}

export interface Lifted {
  source: string;
  /** Whether a layer of it is drawn as if there were no terrain in front. */
  isBuried: (layer: string) => boolean;
  /** The height (m) of what the symbols are on, in mercator. */
  heightAt: (x: number, y: number) => number | undefined;
}

/**
 * Puts the symbols of a source onto lines above or below the ground. MapLibre has `symbol-height-offset` for that, but
 * lays out text along a line at the height of the terrain all the same: for the tiles of this source it gets that of the
 * line. And what is behind the terrain it hides, by a texture with the depth of that: for the buried layers it gets one
 * that is as far away as can be. Gives a function that takes it back.
 */
export function liftSymbols(map: MaplibreMap, { source, isBuried, heightAt }: Lifted): () => void {
  const inner = map as unknown as Inner;
  const { painter } = inner;
  const own = painter?.renderLayer;
  if (!painter || !own) return () => {};

  let ground: { terrain: NonNullable<Inner["terrain"]>; own: Elevation; ours: Elevation } | undefined;
  const release = () => {
    if (ground && ground.terrain.getElevation === ground.ours) delete ground.terrain.getElevation;
    ground = undefined;
  };
  /** While a layer of the source is drawn all tiles are of it. */
  let drawing = false;
  /** When symbols are placed only the ids of the tiles tell. They belong to one source all their life. */
  const known = new WeakMap<TileID, boolean>();
  const isOurs = (tile: TileID) => {
    if (drawing) return true;
    let is = known.get(tile);
    if (is === undefined) known.set(tile, (is = inner.style?.tileManagers?.[source]?.getTileByID?.(tile.key)?.tileID === tile));
    return is;
  };
  const watch = () => {
    const { terrain } = inner;
    if (terrain === ground?.terrain) return;
    release();
    const own = terrain?.getElevation;
    if (!terrain || !own) return;
    const ours: Elevation = (tile, x, y, extent = TILE_EXTENT) => {
      if (isOurs(tile)) {
        const { z, x: column, y: row } = tile.canonical;
        const height = heightAt((column + x / extent) / 2 ** z, (row + y / extent) / 2 ** z);
        if (height !== undefined) return height;
      }
      return own.call(terrain, tile, x, y, extent);
    };
    terrain.getElevation = ours;
    ground = { terrain, own, ours };
  };

  let far: { gl: WebGL2RenderingContext; texture: WebGLTexture } | undefined;
  const farthest = (gl: WebGL2RenderingContext) => {
    // With a new context MapLibre has a new painter. To ask for it (`isTexture`) would wait for the graphics card in every frame.
    if (far?.gl === gl) return far.texture;
    const texture = gl.createTexture()!;
    const bound = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4).fill(255));
    for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.NEAREST);
    gl.bindTexture(gl.TEXTURE_2D, bound);
    far = { gl, texture };
    return texture;
  };
  let transform: { kind: object; undo?: () => void } | undefined;
  const watchTransform = (now: object | undefined) => {
    const kind = now && (Object.getPrototypeOf(now) as object);
    if (!kind || kind === transform?.kind) return;
    transform?.undo?.();
    transform = { kind, undo: blendProjection(now) };
  };
  const ours = function (this: unknown, ...args: unknown[]) {
    watch();
    watchTransform((args[4] as { transform?: object } | undefined)?.transform);
    const { terrain } = inner;
    const gl = painter.context?.gl;
    const layer = args[2] as { id: string; source?: string } | undefined;
    if (!terrain || layer?.source !== source) return own.apply(this, args);
    const depth = terrain._fboDepthTexture;
    drawing = true;
    if (depth && gl && isBuried(layer.id)) terrain._fboDepthTexture = { texture: farthest(gl) };
    try {
      own.apply(this, args);
    } finally {
      drawing = false;
      terrain._fboDepthTexture = depth;
    }
  };
  painter.renderLayer = ours;
  return () => {
    if (painter.renderLayer === ours) painter.renderLayer = own;
    release();
    transform?.undo?.();
    transform = undefined;
    if (far) far.gl.deleteTexture(far.texture);
    far = undefined;
  };
}

/** So far away (mercator) {@link LineHeights} looks for a line: about 200 m. */
const HEIGHTS_FAR = 5e-6;
/** Size of the cells (mercator) for which it keeps what may be closest: about 20 m. */
const HEIGHTS_CELL = 5e-7;

/** A line in mercator: x, y and height (m) of its points, one after the other. */
type Flat = Float64Array;

/** The heights along the lines of the symbols. MapLibre asks for them for every symbol in every frame, at the same few places. */
export class LineHeights {
  /** All of them, with the box (degrees) around each. In mercator once somebody asks nearby. */
  private readonly lines: { points: number[][]; west: number; south: number; east: number; north: number; flat?: Flat }[] = [];
  /** By cell the stretches that may be closest to a point in it, each from a to b: ax, ay, height, bx, by, height. */
  private readonly cells = new Map<number, number[]>();
  /** The same by cells of {@link HEIGHTS_FAR}, with all that lies around. */
  private readonly wide = new Map<number, number[]>();

  constructor({ features }: DeckLabels) {
    for (const { geometry } of features) {
      if (geometry.type !== "LineString") continue;
      let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [lng, lat] of geometry.coordinates) {
        if (lng < west) west = lng;
        if (lng > east) east = lng;
        if (lat < south) south = lat;
        if (lat > north) north = lat;
      }
      this.lines.push({ points: geometry.coordinates, west, south, east, north });
    }
  }

  at(x: number, y: number): number | undefined {
    const [column, row] = [Math.floor(x / HEIGHTS_CELL), Math.floor(y / HEIGHTS_CELL)];
    const key = column * 0x4000000 + row;
    let near = this.cells.get(key);
    if (!near) this.cells.set(key, (near = this.near((column + 0.5) * HEIGHTS_CELL, (row + 0.5) * HEIGHTS_CELL)));
    let least = Infinity;
    let height: number | undefined;
    for (let i = 0; i < near.length; i += 6) {
      const d = squareTo(x, y, near, i);
      if (d >= least) continue;
      least = d;
      height = near[i + 2] + (near[i + 5] - near[i + 2]) * fractionOf(x, y, near, i);
    }
    return height;
  }

  /** The stretches that may be closest to a point of the cell around x, y. */
  private near(x: number, y: number): number[] {
    const around = this.around(x, y);
    const distances: number[] = [];
    let least = HEIGHTS_FAR ** 2;
    for (let i = 0; i < around.length; i += 6) {
      const d = squareTo(x, y, around, i);
      distances.push(d);
      if (d < least) least = d;
    }
    // From a point of the cell to a line it is half a diagonal more or less than from the middle.
    const most = (Math.sqrt(least) + HEIGHTS_CELL * Math.SQRT2) ** 2;
    const near: number[] = [];
    for (let i = 0; i < around.length; i += 6) if (distances[i / 6] <= most) for (let k = i; k < i + 6; k++) near.push(around[k]);
    return near;
  }

  /** The stretches within {@link HEIGHTS_FAR} and a cell of x, y, and some more. */
  private around(x: number, y: number): number[] {
    const [column, row] = [Math.floor(x / HEIGHTS_FAR), Math.floor(y / HEIGHTS_FAR)];
    const key = column * 0x4000000 + row;
    let around = this.wide.get(key);
    if (around) return around;
    this.wide.set(key, (around = []));
    const { lng: west, lat: north } = new MercatorCoordinate((column - 1.2) * HEIGHTS_FAR, (row - 1.2) * HEIGHTS_FAR).toLngLat();
    const { lng: east, lat: south } = new MercatorCoordinate((column + 2.2) * HEIGHTS_FAR, (row + 2.2) * HEIGHTS_FAR).toLngLat();
    const [middleX, middleY] = [(column + 0.5) * HEIGHTS_FAR, (row + 0.5) * HEIGHTS_FAR];
    const seen = new Set<number>();
    for (const line of this.lines) {
      if (line.west > east || line.east < west || line.south > north || line.north < south) continue;
      const flat = (line.flat ??= flatOf(line.points));
      for (let i = 0; i + 3 < flat.length; i += 3) {
        if (squareTo(middleX, middleY, flat, i) > (2 * HEIGHTS_FAR) ** 2) continue;
        // The same one comes for several zooms.
        // One number that no other has, as good as: a string for each would cost more than all the rest.
        const id = (flat[i] - middleX) * Math.E + (flat[i + 1] - middleY) * Math.PI + (flat[i + 3] - middleX) * Math.SQRT2 + (flat[i + 4] - middleY) * Math.LN2;
        if (seen.has(id)) continue;
        seen.add(id);
        for (let k = i; k < i + 6; k++) around.push(flat[k]);
      }
    }
    return around;
  }
}

/** The square of the distance from x, y to the stretch at i, see {@link LineHeights}. */
function squareTo(x: number, y: number, of: ArrayLike<number>, i: number): number {
  const t = fractionOf(x, y, of, i);
  const [ex, ey] = [of[i] + t * (of[i + 3] - of[i]) - x, of[i + 1] + t * (of[i + 4] - of[i + 1]) - y];
  return ex * ex + ey * ey;
}

/** Where on the stretch at i the point closest to x, y is. */
function fractionOf(x: number, y: number, of: ArrayLike<number>, i: number): number {
  const dx = of[i + 3] - of[i];
  const dy = of[i + 4] - of[i + 1];
  const l2 = dx * dx + dy * dy;
  return l2 ? Math.max(0, Math.min(1, ((x - of[i]) * dx + (y - of[i + 1]) * dy) / l2)) : 0;
}

function flatOf(points: number[][]): Flat {
  const flat = new Float64Array(points.length * 3);
  for (const [n, [lng, lat, height]] of points.entries()) {
    const { x, y } = MercatorCoordinate.fromLngLat({ lng, lat });
    flat.set([x, y, height], n * 3);
  }
  return flat;
}

/** The symbols of tunnels, far bridges and lifts at the height of their lines: copies of the style's layers, each right above its own. */
export class LineLabels {
  private labels: DeckLabels = { type: "FeatureCollection", features: [] };
  /** The copies on the map. */
  private readonly copies = new Map<string, NameSort>();
  private heights = new LineHeights(this.labels);
  private hasHeights = false;
  private readonly undo: () => void;
  /** Stops waiting for the symbols that are on their way, and whether others have come since. */
  private waiting?: () => void;
  private late = false;

  constructor(
    private readonly map: MaplibreMap,
    private readonly prefix: string,
    /** The style's layers with symbols along the roads, as they are without us. */
    private readonly styleLayers: () => SymbolLayerSpecification[],
    /** Which of them draw a feature. */
    private readonly layersOf: (look: { properties: Record<string, unknown>; tileZoom: number }) => string[],
    /** How many zooms later than others the symbols of a layer get closer. */
    private readonly later: (layer: SymbolLayerSpecification) => number,
  ) {
    this.undo = liftSymbols(map, { source: this.id, isBuried: (id) => this.copies.get(id) === "tunnels", heightAt: (x, y) => this.heights.at(x, y) });
  }

  private get id() {
    return `${this.prefix}line_labels`;
  }

  /** Whether the last symbols are on the map. */
  get isIdle(): boolean {
    return !this.waiting;
  }

  /** Whether all that was added is still there: a new style takes it away. */
  get intact(): boolean {
    return [...this.copies.keys()].every((id) => this.map.getLayer(id));
  }

  set(labels: DeckLabels) {
    this.labels = labels;
    this.apply();
  }

  apply() {
    const { map, labels } = this;
    const source = map.getSource(this.id) as GeoJSONSource | undefined;
    if (!labels.features.length && !source) return;
    // While the map loads this comes again and again: what is on its way is shown first, or nothing would be until the last one.
    if (source && this.waiting) {
      this.late = true;
      return;
    }
    // The text changes its height together with the shields, which have theirs in the tiles.
    const heights = new LineHeights(labels);
    if (!source || !this.hasHeights) this.heights = heights;
    this.hasHeights = labels.features.length > 0;
    this.waiting = onceLoaded(map, this.id, () => {
      this.waiting = undefined;
      this.heights = heights;
      if (!this.late) return;
      this.late = false;
      this.apply();
    });
    if (source) source.setData(labels as never);
    // Whole lines in every tile: MapLibre puts a symbol into the middle of what the tile has of a line.
    else map.addSource(this.id, { type: "geojson", data: labels as never, maxzoom: 14, buffer: 512, tolerance: 0 });
    this.copyLayers();
  }

  /** Only of the layers that draw any of them. They stay when others come. */
  private copyLayers() {
    const { map } = this;
    const wanted = new Set<string>();
    const seen = new Set<string>();
    for (const { properties } of this.labels.features) {
      const own = Object.fromEntries(Object.entries(properties).filter(([key]) => !OURS.has(key)));
      const [sort, sourceLayer] = [String(properties[NAME_SORT]), String(properties[NAME_LAYER])];
      const key = `${sort}|${sourceLayer}|${JSON.stringify(own)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      for (let tileZoom = 0; tileZoom <= 24; tileZoom++) for (const id of this.layersOf({ properties: own, tileZoom })) wanted.add(`${sort}|${id}`);
    }
    const missing = (layer: SymbolLayerSpecification, sort: NameSort) => wanted.has(`${sort}|${layer.id}`) && !this.copies.has(this.copyOf(layer.id, sort));
    if (![...wanted].some((key) => !this.copies.has(this.copyOf(key.slice(key.indexOf("|") + 1), key.slice(0, key.indexOf("|")) as NameSort)))) return;
    const order = map.getLayersOrder();
    for (const layer of this.styleLayers()) for (const sort of SORTS) if (missing(layer, sort)) this.copy(layer, sort, order[order.indexOf(layer.id) + 1]);
  }

  private copyOf(id: string, sort: NameSort) {
    return `${this.id}:${sort}:${id}`;
  }

  private copy(layer: SymbolLayerSpecification, sort: NameSort, before: string | undefined) {
    const { "source-layer": sourceLayer, ...rest } = layer;
    const id = this.copyOf(layer.id, sort);
    const layout: Record<string, unknown> = {
      ...layer.layout,
      "symbol-height-anchor": "absolute",
      "symbol-height-offset": ["get", LABEL_HEIGHT],
      "symbol-placement": "line-center",
    };
    delete layout["symbol-spacing"];
    const written = "text-field" in layout && layout["text-rotation-alignment"] !== "viewport";
    const later = this.later(layer);
    const filter = [
      "all",
      ...(layer.filter ? [layer.filter] : []),
      ["==", ["get", NAME_SORT], sort],
      ["==", ["get", NAME_LAYER], sourceLayer],
      ["==", ["get", LABEL_KIND], written ? "name" : "icon"],
      [">=", ["zoom"], ["+", ["get", NAME_FROM], ["case", ["has", NAME_FIRST], 0, later]]],
      ["<", ["zoom"], ["+", ["get", NAME_TO], later]],
    ];
    this.map.addLayer({ ...rest, id, source: this.id, filter, layout } as never, before);
    this.copies.set(id, sort);
  }

  /** The style is gone, and with it all that was added. */
  stop() {
    this.forget();
    this.undo();
  }

  private forget() {
    this.waiting?.();
    this.waiting = undefined;
    this.late = false;
  }

  /** Take everything back; the next `apply` starts anew. */
  remove() {
    const { map } = this;
    this.forget();
    for (const id of this.copies.keys()) if (map.getLayer(id)) map.removeLayer(id);
    this.copies.clear();
    if (map.getSource(this.id)) map.removeSource(this.id);
  }
}
