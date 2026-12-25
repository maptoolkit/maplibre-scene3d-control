import { LngLat, MercatorCoordinate } from "maplibre-gl";
import type { CustomLayerInterface, CustomRenderMethodInput, FilterSpecification, Map as MaplibreMap, MapSourceDataEvent } from "maplibre-gl";
import { BRIDGE_PARTS, buildMesh, VERTEX_FLOATS } from "./mesh";
import { buildBridges, Grid, SNAP_M } from "./network";
import { longSpans, type KnownSpan } from "./spans";
import {
  BRIDGE_COLORS,
  bridgeFilter,
  kindOf,
  RAMP_WIDTH,
  ROAD_WIDTHS,
  STAIRS_FILTER,
  type BridgeKind,
  type BridgePart,
  type BridgePiece,
  type Point,
  type Road,
} from "./types";

/** At most one rebuild in this time (ms): tiles arrive one by one. */
const REBUILD_MS = 250;
/** A slow device waits this many times as long as the last rebuild took, so that the map stays usable while tiles load. */
const REBUILD_PAUSE = 4;

/** Size of a cell of the decks' memory in mercator units (10 m at the equator) and how many cells it holds at most. */
const MEMORY_CELL = 2.5e-7;
const MEMORY_MAX = 50000;
/** Long spans remembered at most. */
const SPANS_MAX = 500;
/** The cell itself first, then those around it. */
const NEIGHBOURS = [
  [0, 0],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

export interface BridgeLayerOptions {
  id: string;
  /** The vector source with the roads, on the map already. */
  source: string;
  sourceLayer: string;
  kinds: readonly BridgeKind[];
  /** Zoom of the tiles from which on their bridges are built. */
  tileZoom: number;
  colors?: Partial<Record<BridgePart, string>>;
}

const VERTEX = `#version 300 es
in vec4 a_position; // x, y, height that scales with the exaggeration, height that does not
in vec3 a_normal;
in float a_part;
uniform mat4 u_matrix;
uniform float u_exaggeration;
uniform vec3 u_colors[${BRIDGE_PARTS.length}];
uniform vec3 u_lightpos;
uniform vec3 u_lightcolor;
uniform float u_lightintensity;
out vec3 v_color;
// Shaded like a fill-extrusion, as the buildings around: its walls take the light from the far side.
void main() {
  vec3 color = u_colors[int(a_part + 0.5)];
  float luminance = dot(color, vec3(0.2126, 0.7152, 0.0722));
  float directional = clamp(dot(vec3(-a_normal.xy, a_normal.z), u_lightpos), 0.0, 1.0);
  directional = mix(1.0 - u_lightintensity, max(1.0 - luminance + u_lightintensity, 1.0), directional);
  v_color = clamp((color + 0.03) * directional * u_lightcolor, mix(vec3(0.0), vec3(0.3), 1.0 - u_lightcolor), vec3(1.0));
  gl_Position = u_matrix * vec4(a_position.xy, a_position.z * u_exaggeration + a_position.w, 1.0);
}`;
const FRAGMENT = `#version 300 es
precision mediump float;
in vec3 v_color;
out vec4 color;
void main() { color = vec4(v_color, 1.0); }`;

/**
 * The terrain's height, exaggeration included, or undefined where its data has not loaded: queryTerrainElevation says 0
 * then. MapLibre's internal Terrain tells the difference in newer versions; in the others 0 counts as 0 m.
 */
function elevation(map: MaplibreMap, at: LngLat): number | undefined {
  const h = map.queryTerrainElevation(at) ?? undefined;
  if (h !== 0) return h;
  const terrain = map.terrain as unknown as { getDrawnElevationForLngLat?: (at: LngLat) => number | undefined };
  return terrain.getDrawnElevationForLngLat ? terrain.getDrawnElevationForLngLat(at) : 0;
}

/** Any CSS colour as sRGB 0–1; the browser parses it. */
function parseColor(css: string, fallback: string): [number, number, number] {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return [1, 1, 1];
  context.fillStyle = fallback;
  context.fillStyle = css; // an invalid one leaves the fallback
  context.fillRect(0, 0, 1, 1);
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
  return [r / 255, g / 255, b / 255];
}

/** MapLibre tells the tile of a queried feature, but its types do not. */
type TileFeature = ReturnType<MaplibreMap["querySourceFeatures"]>[number] & { tile?: { z: number; x: number; y: number } };

/** The part of a line inside a box, as the runs it falls into; `cut` tells whether a run's ends lie on the box's edge. */
export function clipLine(line: Point[], [x0, y0, x1, y1]: [number, number, number, number]): { points: Point[]; cut: [boolean, boolean] }[] {
  const out: { points: Point[]; cut: [boolean, boolean] }[] = [];
  let run: { points: Point[]; cut: [boolean, boolean] } | undefined;
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    let [from, to] = [0, 1];
    for (const [p, q] of [
      [-dx, a[0] - x0],
      [dx, x1 - a[0]],
      [-dy, a[1] - y0],
      [dy, y1 - a[1]],
    ]) {
      if (p === 0) {
        if (q < 0) to = -1;
      } else if (p < 0) from = Math.max(from, q / p);
      else to = Math.min(to, q / p);
    }
    if (from >= to) {
      run = undefined;
      continue;
    }
    const point = (t: number): Point => (t === 0 ? a : t === 1 ? b : [a[0] + dx * t, a[1] + dy * t]);
    if (!run || from > 0) out.push((run = { points: [point(from)], cut: [from > 0, false] }));
    run.points.push(point(to));
    if (to < 1) {
      run.cut[1] = true;
      run = undefined;
    }
  }
  return out;
}

/**
 * Draws the bridges of a vector source's roads as generic 3D bridges over the map's terrain. It reads the tiles MapLibre
 * has loaded for the style anyway and loads nothing itself. Without terrain it draws nothing.
 */
export class BridgeLayer implements CustomLayerInterface {
  readonly id: string;
  readonly type = "custom" as const;
  readonly renderingMode = "3d" as const;
  private readonly filter: FilterSpecification;
  private map?: MaplibreMap;
  private gl?: WebGL2RenderingContext;
  private program?: WebGLProgram;
  private vao?: WebGLVertexArrayObject;
  private buffer?: WebGLBuffer;
  private colors = new Float32Array(0);
  private count = 0;
  private key = "";
  /** The vertices are metres around this point. */
  private origin = new MercatorCoordinate(0, 0);
  /** Heights of the decks seen so far, by kind and place, and the terrain they stand on. */
  private readonly decks = new Map<string, number>();
  private terrain = "";
  /** The long spans seen so far, in mercator: a bridge keeps its construction when the map moves on. */
  private spans: KnownSpan[] = [];
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: BridgeLayerOptions) {
    this.id = options.id;
    this.filter = bridgeFilter(options.kinds, options.tileZoom);
  }

  onAdd(map: MaplibreMap, context: WebGLRenderingContext | WebGL2RenderingContext) {
    this.map = map;
    const gl = (this.gl = context as WebGL2RenderingContext);
    const program = gl.createProgram()!;
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, FRAGMENT],
    ] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader); // goes with the program
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) console.error("Scene3dControl: bridge shader", gl.getProgramInfoLog(program));
    this.program = program;
    this.buffer = gl.createBuffer()!;
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    for (const [name, size, offset] of [
      ["a_position", 4, 0],
      ["a_normal", 3, 4],
      ["a_part", 1, 7],
    ] as const) {
      const location = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, VERTEX_FLOATS * 4, offset * 4);
    }
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.colors = new Float32Array(BRIDGE_PARTS.flatMap((part) => parseColor(this.options.colors?.[part] ?? BRIDGE_COLORS[part], BRIDGE_COLORS[part])));
    map.on("sourcedata", this.onSourceData);
    map.on("terrain", this.schedule);
    map.on("moveend", this.schedule);
    map.on("idle", this.schedule);
    this.schedule();
  }

  onRemove(map: MaplibreMap) {
    clearTimeout(this.timer);
    this.timer = undefined;
    map.off("sourcedata", this.onSourceData);
    map.off("terrain", this.schedule);
    map.off("moveend", this.schedule);
    map.off("idle", this.schedule);
    const gl = this.gl;
    if (gl) {
      gl.deleteProgram(this.program!);
      gl.deleteBuffer(this.buffer!);
      gl.deleteVertexArray(this.vao!);
    }
    this.map = this.gl = undefined;
    this.count = 0;
    this.key = "";
  }

  render(_gl: WebGLRenderingContext | WebGL2RenderingContext, args: CustomRenderMethodInput) {
    const { map, gl, program } = this;
    const terrain = map?.getTerrain();
    if (!map || !gl || !program || !terrain || !this.count) return;
    const uniform = (name: string) => gl.getUniformLocation(program, name);
    gl.useProgram(program);
    gl.uniformMatrix4fv(uniform("u_matrix"), false, this.matrix(args.defaultProjectionData.mainMatrix as unknown as ArrayLike<number>));
    gl.uniform1f(uniform("u_exaggeration"), terrain.exaggeration ?? 1);
    gl.uniform3fv(uniform("u_colors"), this.colors);
    const light = map.getLight() as { anchor?: string; position?: [number, number, number]; color?: string; intensity?: number };
    const [r, azimuth, polar] = light.position ?? [1.15, 210, 30];
    // The light's angle runs clockwise from north; with the viewport as its anchor it turns with the map.
    const angle = ((azimuth + (light.anchor === "map" ? 0 : map.getBearing())) * Math.PI) / 180;
    const tilt = (polar * Math.PI) / 180;
    gl.uniform3f(uniform("u_lightpos"), -r * Math.sin(angle) * Math.sin(tilt), -r * Math.cos(angle) * Math.sin(tilt), r * Math.cos(tilt));
    gl.uniform3fv(uniform("u_lightcolor"), this.lightColor(light.color ?? "#ffffff"));
    gl.uniform1f(uniform("u_lightintensity"), light.intensity ?? 0.5);
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(this.vao!);
    gl.drawArrays(gl.TRIANGLES, 0, this.count);
    gl.bindVertexArray(null);
  }

  private light: { css: string; rgb: [number, number, number] } = { css: "", rgb: [1, 1, 1] };
  private lightColor(css: string) {
    if (css !== this.light.css) this.light = { css, rgb: parseColor(css, "#ffffff") };
    return this.light.rgb;
  }

  /** The map's matrix times the step from metres around the origin to mercator; in doubles, a float would jitter. */
  private matrix(m: ArrayLike<number>): Float32Array {
    const { x, y } = this.origin;
    const s = this.origin.meterInMercatorCoordinateUnits();
    const out = new Float32Array(16);
    for (let i = 0; i < 4; i++) {
      out[i] = m[i] * s;
      out[4 + i] = -m[4 + i] * s;
      out[8 + i] = m[8 + i] * s;
      out[12 + i] = m[i] * x + m[4 + i] * y + m[12 + i];
    }
    return out;
  }

  private onSourceData = (e: MapSourceDataEvent) => {
    if (e.sourceId === this.options.source || e.sourceId === this.map?.getTerrain()?.source) this.schedule();
  };

  /** How long the last rebuild took (ms). */
  private took = 0;
  /** The terrain heights the last build asked for, where and what (NaN: none), and whether it could remember its decks. */
  private asked: { at: LngLat; height: number }[] = [];
  private remembered = false;

  private schedule = () => {
    this.timer ??= setTimeout(
      () => {
        this.timer = undefined;
        const start = performance.now();
        this.rebuild();
        this.took = performance.now() - start;
      },
      Math.max(REBUILD_MS, this.took * REBUILD_PAUSE),
    );
  };

  /** Build the bridges of the tiles loaded now; nothing to do when neither they nor the terrain changed. */
  private rebuild() {
    const { map, gl } = this;
    const exaggeration = map?.getTerrain() ? (map.getTerrain()!.exaggeration ?? 1) : 0;
    if (!map || !gl || !exaggeration || !map.getSource(this.options.source)) return;
    const origin = MercatorCoordinate.fromLngLat(map.getCenter());
    const scale = origin.meterInMercatorCoordinateUnits();
    const toLocal = ([lng, lat]: number[]): Point => {
      const c = MercatorCoordinate.fromLngLat(new LngLat(lng, lat));
      return [(c.x - origin.x) / scale, (origin.y - c.y) / scale];
    };
    const pieces = this.pieces(map, origin, scale, toLocal);
    // The key is in mercator, the origin moves with the map.
    const at = (p: Point) => `${Math.round((origin.x + p[0] * scale) * 1e8)},${Math.round((origin.y - p[1] * scale) * 1e8)}`;
    const key = pieces.map((p) => `${p.kind}${p.open}${at(p.points[0])},${at(p.points[p.points.length - 1])}`).join(";");
    const loaded = map.areTilesLoaded();
    const rounded = (h: number | undefined) => (h === undefined ? NaN : Math.round(h * 10));
    if (key === this.key && (this.remembered || !loaded) && this.asked.every(({ at, height }) => Object.is(rounded(elevation(map, at)), height))) return;
    this.key = key;
    this.remembered = loaded;
    this.asked = [];
    const ground = (x: number, y: number) => {
      const at = new MercatorCoordinate(origin.x + x * scale, origin.y - y * scale).toLngLat();
      const h = elevation(map, at);
      this.asked.push({ at, height: rounded(h) });
      return h === undefined ? undefined : h / exaggeration;
    };
    // Decks whose both ends were in view keep their height when the map moves on and an end goes out of it.
    const terrain = map.getTerrain()!.source;
    if (terrain !== this.terrain) {
      this.decks.clear();
      this.spans = [];
    }
    this.terrain = terrain;
    const place = (x: number, y: number) => [Math.floor((origin.x + x * scale) / MEMORY_CELL), Math.floor((origin.y - y * scale) / MEMORY_CELL)];
    const recall = (kind: BridgeKind, x: number, y: number) => {
      const [cx, cy] = place(x, y);
      for (const [i, j] of NEIGHBOURS) {
        const h = this.decks.get(`${kind}${cx + i},${cy + j}`);
        if (h !== undefined) return h;
      }
      return undefined;
    };
    const bridges = buildBridges(pieces, ground, recall);
    if (this.decks.size > MEMORY_MAX) this.decks.clear();
    // Not from coarse terrain or half of an interchange while tiles still load.
    if (loaded) for (const { kind, settled, stations } of bridges) if (settled) for (const s of stations) this.decks.set(`${kind}${place(s.x, s.y)}`, s.base);
    const known = this.spans.map((s) => ({
      ...s,
      start: [(s.start[0] - origin.x) / scale, (origin.y - s.start[1]) / scale] as Point,
      end: [(s.end[0] - origin.x) / scale, (origin.y - s.end[1]) / scale] as Point,
    }));
    const { spans, found } = longSpans(bridges, this.water(map, origin, scale), known);
    if (loaded && found.length) {
      const toMercator = ([x, y]: Point): Point => [origin.x + x * scale, origin.y - y * scale];
      this.spans = [...this.spans, ...found.map((s) => ({ ...s, start: toMercator(s.start), end: toMercator(s.end) }))].slice(-SPANS_MAX);
    }
    const mesh = buildMesh(bridges, this.roads(map, toLocal), spans);
    this.origin = origin;
    this.count = mesh.length / VERTEX_FLOATS;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer!);
    gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    map.triggerRepaint();
  }

  /** Whether a point lies in a lake, a river's bed or the sea, in the tiles loaded now. */
  private water(map: MaplibreMap, origin: MercatorCoordinate, scale: number): (p: Point) => boolean {
    const { source, tileZoom } = this.options;
    const filter = [
      "all",
      [">=", ["zoom"], tileZoom],
      ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon"]]],
      ["!=", ["get", "intermittent"], 1],
    ] as never;
    let polygons: { box: [number, number, number, number]; rings: number[][][] }[] | undefined;
    const load = () =>
      (map.querySourceFeatures(source, { sourceLayer: "water", filter }) as TileFeature[]).flatMap(({ geometry }) =>
        (geometry.type === "Polygon" ? [geometry.coordinates] : geometry.type === "MultiPolygon" ? geometry.coordinates : []).map((rings: number[][][]) => {
          const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
          for (const [x, y] of rings[0]) {
            box[0] = Math.min(box[0], x);
            box[1] = Math.min(box[1], y);
            box[2] = Math.max(box[2], x);
            box[3] = Math.max(box[3], y);
          }
          return { box, rings };
        }),
      );
    return ([px, py]) => {
      polygons ??= load();
      const { lng, lat } = new MercatorCoordinate(origin.x + px * scale, origin.y - py * scale).toLngLat();
      return polygons.some(({ box, rings }) => {
        if (lng < box[0] || lng > box[2] || lat < box[1] || lat > box[3]) return false;
        let inside = false;
        for (const ring of rings)
          for (let i = 1; i < ring.length; i++) {
            const [[ax, ay], [bx, by]] = [ring[i - 1], ring[i]];
            if (ay > lat !== by > lat && lng < ax + ((lat - ay) / (by - ay)) * (bx - ax)) inside = !inside;
          }
        return inside;
      });
    };
  }

  /** What runs on the ground, for the piers to keep off. */
  private roads(map: MaplibreMap, toLocal: (p: number[]) => Point): Road[] {
    const { source, sourceLayer, tileZoom } = this.options;
    const filter = [
      "all",
      [">=", ["zoom"], tileZoom],
      ["!", ["in", ["get", "crossing"], ["literal", ["bridge", "tunnel"]]]],
      ["in", ["get", "type"], ["literal", Object.keys(ROAD_WIDTHS)]],
    ] as never;
    return (map.querySourceFeatures(source, { sourceLayer, filter }) as TileFeature[]).flatMap(({ geometry, properties }) => {
      const lines = geometry.type === "LineString" ? [geometry.coordinates] : geometry.type === "MultiLineString" ? geometry.coordinates : [];
      const width = properties?.ramp === 1 ? RAMP_WIDTH : ROAD_WIDTHS[String(properties?.type)];
      return lines.map((line: number[][]) => ({ points: line.map(toLocal), width }));
    });
  }

  /** The bridge lines of the loaded tiles, each cut at its tile's edge: beyond it the tile repeats its neighbours. */
  private pieces(map: MaplibreMap, origin: MercatorCoordinate, scale: number, toLocal: (p: number[]) => Point): BridgePiece[] {
    const { source, sourceLayer, kinds, tileZoom } = this.options;
    const loaded = new Set(
      (map.querySourceFeatures(source, { sourceLayer, filter: [">=", ["zoom"], tileZoom] as never }) as TileFeature[]).map(({ tile }) =>
        tile ? `${tile.z}/${tile.x}/${tile.y}` : "",
      ),
    );
    /** The tiles that have a loaded one inside. */
    const within = new Set<string>();
    for (const key of loaded) {
      const [z, x, y] = key.split("/").map(Number);
      for (let d = 1; d <= z; d++) within.add(`${z - d}/${x >> d}/${y >> d}`);
    }
    const isLoaded = (z: number, x: number, y: number) => {
      for (let d = 0; z - d >= 0; d++) if (loaded.has(`${z - d}/${x >> d}/${y >> d}`)) return true;
      return within.has(`${z}/${x}/${y}`);
    };
    const query = (filter: FilterSpecification) => map.querySourceFeatures(source, { sourceLayer, filter }) as TileFeature[];
    const pieces: BridgePiece[] = [];
    const add = ({ geometry, properties, tile }: TileFeature, wanted: (points: Point[]) => boolean = () => true) => {
      const lines = geometry.type === "LineString" ? [geometry.coordinates] : geometry.type === "MultiLineString" ? geometry.coordinates : [];
      const kind = kindOf(properties, kinds);
      if (!kind || !lines.length) return;
      const ramp = properties?.ramp === 1;
      const layer = Number(properties?.layer ?? 0);
      let box: [number, number, number, number] | undefined;
      if (tile) {
        // A coarser tile still there while its children load: the coarser one alone, or the bridge would double.
        let covered = false;
        for (let d = 1; d <= tile.z; d++) covered ||= loaded.has(`${tile.z - d}/${tile.x >> d}/${tile.y >> d}`);
        if (covered) return;
        const size = 1 / 2 ** tile.z / scale;
        const x0 = -origin.x / scale + tile.x * size;
        const y1 = origin.y / scale - tile.y * size;
        box = [x0, y1 - size, x0 + size, y1];
      }
      for (const line of lines) {
        const points = line.map(toLocal);
        if (!wanted(points)) continue;
        if (!box || !tile) {
          pieces.push({ points, kind, ramp, layer });
          continue;
        }
        const [x0, y0, x1, y1] = box;
        const open = (p: Point) => {
          const gaps = [p[0] - x0, x1 - p[0], y1 - p[1], p[1] - y0].map(Math.abs);
          const side = gaps.indexOf(Math.min(...gaps));
          const [dx, dy] = [
            [-1, 0],
            [1, 0],
            [0, -1],
            [0, 1],
          ][side];
          return !isLoaded(tile.z, tile.x + dx, tile.y + dy);
        };
        for (const { points: part, cut } of clipLine(points, box))
          pieces.push({ points: part, kind, ramp, layer, open: [cut[0] && open(part[0]), cut[1] && open(part[part.length - 1])] });
      }
    };
    for (const feature of query(this.filter)) add(feature);
    // The stairs up to a path's bridge are not part of it in the data.
    if (kinds.includes("path") && kinds.includes("steps")) {
      const ends = new Grid<Point>(SNAP_M);
      for (const { kind, points } of pieces) if (kind === "path") for (const p of [points[0], points[points.length - 1]]) ends.add(...p, p);
      const atEnd = (p: Point) => ends.near(...p).some((e) => Math.hypot(e[0] - p[0], e[1] - p[1]) < SNAP_M);
      const stairs = query(["all", [">=", ["zoom"], tileZoom], STAIRS_FILTER] as unknown as FilterSpecification);
      for (const feature of stairs) add(feature, (points) => atEnd(points[0]) !== atEnd(points[points.length - 1]));
    }
    return pieces;
  }
}
