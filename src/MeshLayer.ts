import type { CustomLayerInterface, CustomRenderMethodInput, FilterSpecification, Map as MaplibreMap, MapSourceDataEvent } from "maplibre-gl";
import { areaOf, type Area } from "./area";
import { viewAround } from "./globe";
import { boxesOf, inView } from "./inView";
import { LngLat, MercatorCoordinate } from "./mercator";
import type { Ground, Point } from "./bridges/types";
import { GROW_UNIT, pack, PACKED_BYTES, QUAD, type Steps } from "./mesh";
import { ribbonBoxesOf, groundOf, RibbonRenderer } from "./RibbonRenderer";
import type { NameCourse, Names, NameSort, NameTiles } from "./names";
import type { LabelLine } from "./bridges/labels";
import { ribbonSteps, type Look, type Ribbon, type StyleLines } from "./styleLines";
import type { Built, First } from "./worker/protocol";
import { cutter as spansCutter } from "./groundLines";

/** At most one rebuild in this time (ms): tiles arrive one by one. */
const REBUILD_MS = 250;
/** While the map moves or loads a slow device waits this many times as long as the last rebuild took, so that the map stays usable. */
const REBUILD_PAUSE = 4;
/** A rebuild in steps goes on for this long (ms) at a time, then the map gets its turn: less while it moves, for the frames in between. */
const SLICE_MS = { moving: 12, still: 32 };

/** A line goes on at the height of another one that ends this close (m). */
const AT_END_M = 20;

/** MapLibre draws the terrain of a tile with so many cells to a side, less than its height at a point tells. */
export const TERRAIN_CELLS = 128;

/** The parts of a mesh in the order of their index in the vertices, with their colours. */
export interface MeshStyle<Part extends string> {
  parts: readonly Part[];
  defaults: Record<Part, string>;
  colors?: Partial<Record<Part, string>>;
  /** Parts that look as their colour says, whatever the light: like the map's own surfaces, not like a building. */
  unlit?: readonly Part[];
}

/** The tiles to read. */
export interface TileOptions {
  /** The vector source, on the map already. */
  source: string;
  sourceLayer: string;
  /** Zoom of the tiles from which on their features are built. */
  tileZoom: number;
  /** The style's own lines of these tiles, for what is drawn as the style draws it. */
  lines?: () => StyleLines;
  /** Takes the names and shields along what is drawn off the ground; shared by the layers of the same roads. */
  names?: Names;
  /** `false`: only the lines of the style over and under the terrain, nothing built around them. */
  models?: boolean;
  /** Builds the mesh elsewhere. */
  remote?: Remote;
}

/** Builds for the layers beside the map's own thread. */
export interface Remote {
  /**
   * Asks for a build. `false` where it cannot, and `undefined` as the answer where it failed: the layer builds itself then.
   * Without `built` nothing has changed. `lines` have the rows that the ribbons name.
   */
  request(layer: string, wish: RemoteWish, answer: (done?: RemoteDone) => void): boolean;
  /** From now on gives a layer the lines of what its builds do not have yet, as soon as its tiles are there; see {@link MeshLayer.firstSteps}. */
  follow(layer: string, source: string, wish: () => RemoteWish, show: (first?: First, lines?: StyleLines) => void): void;
  remove(layer: string): void;
  /** Whether it takes the builds. */
  readonly isWorking: boolean;
}
export interface RemoteWish {
  lines?: StyleLines;
  sources: string[];
  /** Whether the courses of the decks are needed. */
  courses: boolean;
}
export interface RemoteDone {
  built?: Built;
  made?: unknown;
  lines?: StyleLines;
  took: number;
  /** It was built with lines the style no longer has, and is not given: another one is needed. */
  isOld?: boolean;
  /** What this build does not have, of tiles that came while it ran. */
  first?: First;
}

/** A line as one tile holds it. */
export interface Piece {
  points: Point[];
  /** Whether the start / the end was cut at the edge of a tile whose neighbour has not loaded. */
  open?: [start: boolean, end: boolean];
  /** Whether the start / the end was cut at the edge of a tile. */
  cut?: [start: boolean, end: boolean];
  /** Which tiles around its ends have not loaded; another value asks for a rebuild. */
  missing?: string;
}

/** What a build works with: metres around the middle of the map. */
export interface Scope {
  map: MaplibreMap;
  /** Whether all tiles in view have loaded. */
  loaded: boolean;
  /** Whether the map has no terrain. */
  flat: boolean;
  toLocal: (lngLat: number[]) => Point;
  toLngLat: (p: Point) => LngLat;
  toMercator: (p: Point) => Point;
  fromMercator: (p: Point) => Point;
  /** See `cutter`. */
  cut?: Cutter;
  /** What this build has read from the tiles: the same all along, also when it takes its time. */
  read?: Reads;
}

/** What a build was made of, in mercator and by kind, and how high (m) the lines on the map end there. */
export interface Made {
  lines: Map<string, Point[][]>;
  ends: { at: Point; height: number }[];
}
/** A line that the builds have lies this close (m) to the same one in a tile of another zoom, or so many pixels of that tile. */
const SAME_M = 3;
const TILE_PX = 512;

/** The lines of a feature inside its tile; `wanted` picks them by their whole course. */
export type Cutter = (feature: TileFeature, wanted?: (points: Point[]) => boolean) => Piece[];

/** How many widths that change with the zoom a mesh may have. */
export const WIDTHS_MAX = 32;

const vertexShader = (parts: number) => `#version 300 es
in vec4 a_position; // x, y, height that scales with the exaggeration, height that does not
in vec3 a_normal;
in float a_part;
in vec2 a_grow; // the way it moves as its line gets wider, see GROW_UNIT
in float a_width; // which width
uniform mat4 u_matrix;
uniform float u_exaggeration;
uniform vec4 u_colors[${parts}]; // 1 as the fourth: without light
uniform float u_wider[${WIDTHS_MAX}]; // by how much (m) more than in the vertices
uniform vec3 u_lightpos;
uniform vec3 u_lightcolor;
uniform float u_lightintensity;
out vec3 v_color;
// Shaded like a fill-extrusion, as the buildings around: its walls take the light from the far side.
void main() {
  vec4 part = u_colors[int(a_part + 0.5)];
  vec3 color = part.rgb;
  float luminance = dot(color, vec3(0.2126, 0.7152, 0.0722));
  float directional = clamp(dot(vec3(-a_normal.xy, a_normal.z), u_lightpos), 0.0, 1.0);
  directional = mix(1.0 - u_lightintensity, max(1.0 - luminance + u_lightintensity, 1.0), directional);
  v_color = clamp((color + 0.03) * directional * u_lightcolor, mix(vec3(0.0), vec3(0.3), 1.0 - u_lightcolor), vec3(1.0));
  if (part.a > 0.5) v_color = color;
  vec2 at = a_position.xy + a_grow * u_wider[int(a_width + 0.5)] / ${GROW_UNIT}.0;
  gl_Position = u_matrix * vec4(at, a_position.z * u_exaggeration + a_position.w, 1.0);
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

/**
 * What was read from the tiles of a map since it last drew or got data: the layers ask for much of the same, each of
 * them every time something has changed, and the tiles change in between only then.
 */
interface Reads {
  queries: Map<string, TileFeature[]>;
  /** The origin the cut lines are around. */
  origin: string;
  /** By what a layer reads: the lines of a feature inside its tile. */
  cuts: Map<string, { cutter?: Cutter; pieces: WeakMap<TileFeature, Piece[]> }>;
}
const reads = new WeakMap<MaplibreMap, Reads>();
/** Polygons of water, ready to be asked for points: a build does so for ships, towers and piers, and the next one reads the same tiles. */
const waters = new WeakMap<Point[][], Area>();
/** The filters MapLibre has checked already. */
const checked = new Set<string>();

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
export type TileFeature = ReturnType<MaplibreMap["querySourceFeatures"]>[number] & { tile?: { z: number; x: number; y: number } };

/** The part of a line inside a box, as the runs it falls into; `cut` tells whether a run's ends lie on the box's edge. */
export function clipLine(line: Point[], [x0, y0, x1, y1]: [number, number, number, number]): { points: Point[]; cut: [boolean, boolean] }[] {
  const out: { points: Point[]; cut: [boolean, boolean] }[] = [];
  let run: { points: Point[]; cut: [boolean, boolean] } | undefined;
  const isInside = (p: Point) => p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1];
    const b = line[i];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    let from = 0;
    let to = 1;
    // Most lie all inside.
    if (!(isInside(a) && isInside(b)))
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
 * Draws a mesh made from the lines of a vector source over the map's terrain. It reads the tiles MapLibre has loaded for
 * the style anyway and loads nothing itself. Without terrain it draws nothing, unless {@link MeshLayer.onFlat}.
 */
export abstract class MeshLayer<Part extends string, P extends Piece> implements CustomLayerInterface {
  readonly type = "custom" as const;
  readonly renderingMode = "3d" as const;
  protected map?: MaplibreMap;
  private gl?: WebGL2RenderingContext;
  private program?: WebGLProgram;
  private vao?: WebGLVertexArrayObject;
  private buffer?: WebGLBuffer;
  /** How four vertices make the two triangles of a quad, for as many quads as there have been. */
  private indices?: WebGLBuffer;
  private indexed = 0;
  private colors = new Float32Array(0);
  private quads = 0;
  /** Around its parts, to draw only those in view. */
  private boxes: Float32Array = new Float32Array(0);
  /** Lines as the style draws them, set by the build. */
  protected ribbons: Ribbon[] = [];
  /** Whether they run under the ground: then they show only where something hides them, and shine through it. */
  protected readonly buried: boolean = false;
  protected readonly ribbonOpacity: number = 1;
  /** Draws other lines under the ground, right after those of the layer. */
  drawBuried?: (args: CustomRenderMethodInput) => void;
  private ribbonRenderer?: RibbonRenderer;
  /** The lines of what has no mesh yet. */
  private firstRenderer?: RibbonRenderer;
  private firstOrigin = new MercatorCoordinate(0, 0);
  private lines?: StyleLines;
  private key = "";
  /** The vertices are metres around this point. */
  private origin = new MercatorCoordinate(0, 0);
  private terrain = "";
  private timer?: ReturnType<typeof setTimeout>;
  /** When the timer goes off. */
  private due = 0;

  constructor(
    readonly id: string,
    protected readonly tiles: TileOptions,
    private readonly style: MeshStyle<Part>,
  ) {}

  /** Whether it is there on a map without terrain as well. */
  protected readonly onFlat: boolean = false;
  /** Other sources whose tiles it reads. */
  protected otherSources(): string[] {
    return [];
  }
  /** Whether the last build was for a map without terrain, and the one that is drawn. */
  private flat = false;
  private drawnFlat = false;
  /** How far (m) from the ends of a line the build looks for others. */
  protected readonly reach: number = 0;
  /** The lines to build from. */
  protected abstract pieces(scope: Scope): P[];
  /** What tells a piece from another one in the same place. */
  protected abstract keyOf(piece: P): string;
  protected abstract build(pieces: P[], ground: Ground, scope: Scope): Float32Array | Steps<Float32Array>;
  /** The lines for what of `pieces` the builds do not have yet: quick and plain, at about the height of the mesh that follows. */
  protected first?(pieces: P[], ground: Ground, scope: Scope, heightAt: (p: Point) => number | undefined): Ribbon[] | Steps<Ribbon[]>;
  /** What of the tiles the style leaves to this layer. */
  protected firstPieces(scope: Scope): P[] {
    return this.pieces(scope);
  }
  /** Whether a build draws a piece. */
  protected draws?(piece: P): boolean;
  /** After a build, and also when there was nothing to build: other tiles may have loaded. */
  protected settle?(scope: Scope, built: boolean): void;
  /** By how much (m) each of the mesh's widths is larger at a zoom than it was built. */
  protected wider?(zoom: number, latitude: number, globalState: Record<string, unknown>): Float32Array;
  /** The colours with those that follow the style: four numbers per part, see `u_colors`. */
  protected recolor?(own: Float32Array, zoom: number, globalState: Record<string, unknown>): Float32Array;
  /** The mesh of the last build is on the map now. */
  protected drawn?(): void;
  /** Another terrain: what was remembered of the old one no longer holds. */
  protected abstract forget(): void;

  onAdd(map: MaplibreMap, context: WebGLRenderingContext | WebGL2RenderingContext) {
    this.map = map;
    const gl = (this.gl = context as WebGL2RenderingContext);
    const program = gl.createProgram()!;
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertexShader(this.style.parts.length)],
      [gl.FRAGMENT_SHADER, FRAGMENT],
    ] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader); // goes with the program
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) console.error(`Scene3dControl: ${this.id} shader`, gl.getProgramInfoLog(program));
    this.program = program;
    this.ribbonRenderer = new RibbonRenderer(gl, this.id);
    this.firstRenderer = new RibbonRenderer(gl, this.id, this.ribbonRenderer);
    this.buffer = gl.createBuffer()!;
    this.indices = gl.createBuffer()!;
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indices);
    for (const [name, size, type, normalized, offset] of [
      ["a_position", 4, gl.FLOAT, false, 0],
      ["a_normal", 3, gl.BYTE, true, 16],
      ["a_part", 1, gl.BYTE, false, 19],
      ["a_grow", 2, gl.SHORT, false, 20],
      ["a_width", 1, gl.BYTE, false, 24],
    ] as const) {
      const location = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, type, normalized, PACKED_BYTES, offset);
    }
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    const { parts, defaults, colors, unlit } = this.style;
    this.colors = new Float32Array(parts.flatMap((part) => [...parseColor(colors?.[part] ?? defaults[part], defaults[part]), +!!unlit?.includes(part)]));
    map.on("sourcedata", this.onSourceData);
    map.on("data", this.onChange);
    map.on("render", this.onChange);
    map.on("move", this.onChange);
    map.on("terrain", this.schedule);
    map.on("moveend", this.schedule);
    map.on("idle", this.schedule);
    if (this.first) this.tiles.remote?.follow(this.id, this.tiles.source, this.wish, this.putFirst);
    this.schedule();
  }

  onRemove(map: MaplibreMap) {
    clearTimeout(this.timer);
    clearTimeout(this.next);
    this.timer = this.work = undefined;
    this.asking = undefined;
    this.tiles.remote?.remove(this.id);
    this.stale = false;
    map.off("sourcedata", this.onSourceData);
    map.off("data", this.onChange);
    map.off("render", this.onChange);
    map.off("move", this.onChange);
    map.off("terrain", this.schedule);
    map.off("moveend", this.schedule);
    map.off("idle", this.schedule);
    const gl = this.gl;
    if (gl) {
      gl.deleteProgram(this.program!);
      gl.deleteBuffer(this.buffer!);
      gl.deleteBuffer(this.indices!);
      gl.deleteVertexArray(this.vao!);
      this.firstRenderer?.remove();
      this.ribbonRenderer?.remove();
    }
    this.ribbonRenderer = this.firstRenderer = this.lines = undefined;
    this.finished = undefined;
    this.map = this.gl = undefined;
    this.quads = this.indexed = 0;
    this.key = "";
  }

  /** Whether the last build is on the map: with terrain, or without it if it is there on a flat map as well. */
  protected get shown(): boolean {
    const terrain = this.map?.getTerrain();
    return !!this.map && (!!terrain || this.onFlat) && !terrain === this.drawnFlat;
  }

  render(_gl: WebGLRenderingContext | WebGL2RenderingContext, args: CustomRenderMethodInput) {
    const { map, gl, program } = this;
    if (!map || !gl || !program || !this.shown) return;
    const terrain = map.getTerrain();
    const view = viewAround(this.origin, args.defaultProjectionData);
    const { matrix, globe } = view;
    const exaggeration = terrain?.exaggeration ?? 1;
    const draw = (renderer: RibbonRenderer | undefined, origin: MercatorCoordinate, { matrix, globe }: typeof view) =>
      renderer?.draw({
        matrix,
        globe,
        exaggeration,
        zoom: map.getZoom(),
        latitude: origin.toLngLat().lat,
        globalState: map.getGlobalState?.() ?? {},
        opacity: this.ribbonOpacity,
        buried: this.buried,
        centre: map.getCenterElevation(),
        ground: groundOf(map),
      });
    const ribbons = () => {
      if (this.firstRenderer?.isUsed) draw(this.firstRenderer, this.firstOrigin, viewAround(this.firstOrigin, args.defaultProjectionData));
      draw(this.ribbonRenderer, this.origin, view);
    };
    // Under the ground before the rest, so that they do not shine through what stands in the open.
    if (this.buried) {
      ribbons();
      this.drawBuried?.(args);
    }
    // From so far that the map is a globe there are only lines, and at most a mesh of before that is on its way out.
    if (this.quads && !globe) this.drawMesh(map, gl, program, matrix, exaggeration);
    if (!this.buried) ribbons();
  }

  private drawMesh(map: MaplibreMap, gl: WebGL2RenderingContext, program: WebGLProgram, matrix: Float32Array, exaggeration: number) {
    const wider = this.wider?.(map.getZoom(), this.origin.toLngLat().lat, map.getGlobalState?.() ?? {}) ?? new Float32Array(WIDTHS_MAX);
    const reach = wider.reduce((most, w) => Math.max(most, Math.abs(w)), 0);
    const ranges = inView(this.boxes, this.quads, matrix, exaggeration, reach);
    if (!ranges.length) return;
    const uniform = (name: string) => gl.getUniformLocation(program, name);
    gl.useProgram(program);
    gl.uniformMatrix4fv(uniform("u_matrix"), false, matrix);
    gl.uniform1f(uniform("u_exaggeration"), exaggeration);
    gl.uniform4fv(uniform("u_colors"), this.recolor?.(this.colors, map.getZoom(), map.getGlobalState?.() ?? {}) ?? this.colors);
    gl.uniform1fv(uniform("u_wider"), wider);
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
    for (let i = 0; i < ranges.length; i += 2) gl.drawElements(gl.TRIANGLES, ranges[i + 1] * QUAD.length, gl.UNSIGNED_INT, ranges[i] * QUAD.length * 4);
    gl.bindVertexArray(null);
  }

  private light: { css: string; rgb: [number, number, number] } = { css: "", rgb: [1, 1, 1] };
  private lightColor(css: string) {
    if (css !== this.light.css) this.light = { css, rgb: parseColor(css, "#ffffff") };
    return this.light.rgb;
  }

  private onChange = () => {
    if (this.map) reads.delete(this.map);
  };

  private readsOf(map: MaplibreMap): Reads {
    let read = reads.get(map);
    if (!read) reads.set(map, (read = { queries: new Map(), origin: "", cuts: new Map() }));
    return read;
  }

  private onSourceData = (e: MapSourceDataEvent) => {
    if ([this.tiles.source, ...this.otherSources()].includes(e.sourceId) || e.sourceId === this.map?.getTerrain()?.source) this.schedule();
  };

  /** How long the last rebuild took (ms). */
  private took = 0;
  /** The terrain heights the last build asked for, where and what (NaN: none), and whether it could remember its decks. */
  private asked: { at: LngLat; height: number }[] = [];
  private remembered = false;

  /** The rebuild under way, when it goes on, and whether something has changed since it began. */
  private work?: Steps<void>;
  private next?: ReturnType<typeof setTimeout>;
  private stale = false;

  /** The build asked for elsewhere, until its answer comes. */
  private asking?: object;

  private wish = (): RemoteWish => ({
    lines: this.tiles.lines?.(),
    sources: [this.tiles.source, ...this.otherSources()],
    courses: this.wantsCourses(),
  });

  /** Asks for a build elsewhere; `false` if this layer has to do it itself. */
  private ask(): boolean {
    const { remote } = this.tiles;
    if (!remote) return false;
    const asking = (this.asking = {});
    const isAsked = remote.request(this.id, this.wish(), (done) => {
      if (this.asking !== asking) return;
      this.asking = undefined;
      if (!done) {
        this.took = 0;
        this.advance((this.work = this.allSteps()));
        return;
      }
      this.took = done.took;
      if (done.built) this.put(done.built, done.lines, done.made, done.first);
      else if (done.made !== undefined) {
        this.take?.(done.made);
        this.drawn?.();
      }
      if (this.stale || done.isOld) {
        this.stale = false;
        this.schedule();
      }
    });
    if (!isAsked) this.asking = undefined;
    return isAsked;
  }

  /** What a build notes for the map beside the mesh, and the way back: they may lie in different threads. */
  protected made?(courses: boolean): unknown;
  protected take?(made: unknown): void;
  protected wantsCourses(): boolean {
    return false;
  }

  /** In a worker: where a build goes instead of onto the map. */
  private onBuilt?: (built: Built) => void;
  /** Builds for a map elsewhere, of which `map` is a view; whether there was anything to do. `rest` does what the mesh need not wait for. */
  *buildFor(map: MaplibreMap): Steps<{ built?: Built; made: (courses: boolean) => unknown; rest: Steps<void> }> {
    let built: Built | undefined;
    this.map = map;
    this.onBuilt = (result) => (built = result);
    const work = this.rebuild();
    while (!built && !work.next().done) if (!built) yield;
    return { built, made: (courses) => this.made?.(courses), rest: work };
  }

  /** What the last build was made of, and the same of the one under way. */
  private finished?: Made;
  private making?: Made;
  /** What of it lies on the map now, for {@link MeshLayer.firstSteps} of another layer. */
  get isMadeOf(): Made | undefined {
    return this.finished;
  }

  private note(pieces: P[], { toMercator }: Scope, exaggeration: number): Made {
    const lines: Made["lines"] = new Map();
    for (const piece of pieces) {
      if (this.draws?.(piece) === false) continue;
      const { kind } = piece as P & { kind?: string };
      const line = piece.points.map(toMercator);
      const found = lines.get(kind ?? "");
      if (found) found.push(line);
      else lines.set(kind ?? "", [line]);
    }
    const ends = this.ribbons.flatMap(({ points }) =>
      [points[0], points[points.length - 1]].map(({ x, y, base, offset }) => ({ at: toMercator([x, y]), height: base + offset / exaggeration })),
    );
    return { lines, ends };
  }

  /**
   * The style's lines of what is in the tiles but in no build yet. A build takes a slow device seconds, and the style has
   * left these lines out all the while: a gap in the road. `others` have a part of it.
   */
  *firstSteps(map: MaplibreMap, others: (Made | undefined)[] = []): Steps<First | undefined> {
    const terrain = map.getTerrain();
    const exaggeration = terrain ? (terrain.exaggeration ?? 1) : +this.onFlat;
    const lines = this.tiles.lines?.();
    if (!this.first || !exaggeration || !lines || !map.getSource(this.tiles.source)) return undefined;
    const scope = this.scopeOf(map);
    const pieces = this.firstPieces(scope);
    const known = [this.finished, ...others].filter((made) => made !== undefined);
    const cutters = new Map<string, ReturnType<typeof spansCutter>>();
    const rest = pieces.flatMap((piece): P[] => {
      const { kind = "", tileZoom = this.tiles.tileZoom } = piece as P & { kind?: string; tileZoom?: number };
      const key = `${kind}${tileZoom}`;
      let cut = cutters.get(key);
      if (!cut) {
        const spans = known.flatMap((made) => made.lines.get(kind) ?? []).map((line) => line.map(scope.fromMercator));
        cutters.set(key, (cut = spansCutter(spans, Math.max(SAME_M, this.tileM(scope, tileZoom) / TILE_PX))));
      }
      const { points } = piece;
      const found = cut(points);
      if (!found.cut) return [piece];
      // It goes on where a build has the rest.
      return found.rest.map((part) => {
        const isEnd = [part[0] === points[0], part[part.length - 1] === points[points.length - 1]];
        const flags = (own?: [boolean, boolean]) => isEnd.map((is, i) => !is || !!own?.[i]) as [boolean, boolean];
        return { ...piece, points: part, cut: flags(piece.cut), open: flags(piece.open) };
      });
    });
    if (!rest.length) return undefined;
    yield;
    const ends = known.flatMap((made) => made.ends).map(({ at, height }) => ({ p: scope.fromMercator(at), height }));
    const heightAt = ([x, y]: Point) => ends.find(({ p }) => Math.hypot(p[0] - x, p[1] - y) < AT_END_M)?.height;
    const ground: Ground = (x, y) => {
      if (scope.flat) return 0;
      const h = elevation(map, scope.toLngLat([x, y]));
      return h === undefined ? undefined : h / exaggeration;
    };
    const first = this.first(rest, ground, scope, heightAt);
    const found = Array.isArray(first) ? first : yield* first;
    yield;
    const ribbons = yield* ribbonSteps(found, lines);
    const ribbonBoxes = yield* ribbonBoxesOf(ribbons);
    const [x, y] = scope.toMercator([0, 0]);
    return { ribbons, ribbonBoxes, origin: [x, y] };
  }

  private putFirst = (first?: First, lines?: StyleLines) => {
    const { map, firstRenderer } = this;
    if (!map || !firstRenderer || (!first && !firstRenderer.isUsed)) return;
    if (first && lines) {
      this.firstOrigin = new MercatorCoordinate(...first.origin);
      firstRenderer.set(first.ribbons, lines, first.ribbonBoxes);
    } else firstRenderer.clear();
    map.triggerRepaint();
  };

  /** All that is to do on the map's own thread. */
  private *allSteps(): Steps<void> {
    if (this.map && this.first) {
      const first = yield* this.firstSteps(this.map);
      this.putFirst(first, this.tiles.lines?.());
      yield;
    }
    yield* this.rebuild();
  }

  protected schedule = () => {
    const now = performance.now();
    if (this.timer !== undefined && this.due <= now + REBUILD_MS) return;
    // Nothing more to wait for: a bridge that is still missing would be so for seconds on a map at rest.
    const ready = !!this.map?.areTilesLoaded() && !this.map.isMoving();
    // A build elsewhere does not hold up the map.
    const pause = ready ? REBUILD_MS : Math.max(REBUILD_MS, this.took * (this.tiles.remote?.isWorking ? 1 : REBUILD_PAUSE));
    if (this.timer !== undefined && this.due <= now + pause) return;
    clearTimeout(this.timer);
    this.due = now + pause;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.start();
    }, pause);
  };

  private start() {
    if (this.work || this.asking) {
      this.stale = true;
      return;
    }
    if (this.ask()) return;
    this.took = 0;
    this.advance((this.work = this.allSteps()));
  }

  /** Looks at the map now instead of after a pause: for those who wait for {@link isIdle}. */
  update() {
    if (!this.map) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.start();
  }

  /** Whether a build is neither due nor under way. */
  get isIdle(): boolean {
    return this.timer === undefined && !this.work && !this.asking && !this.stale;
  }
  /** Whether one waits for the pause to end. */
  get isDue(): boolean {
    return this.timer !== undefined && !this.work && !this.asking;
  }
  /** How many builds have come onto the map. */
  builds = 0;

  /** Some steps of a rebuild, and the rest later. */
  private advance(work: Steps<void>) {
    if (work !== this.work) return;
    const start = performance.now();
    const slice = this.map?.isMoving() ? SLICE_MS.moving : SLICE_MS.still;
    let more = false;
    try {
      do more = !work.next().done;
      while (more && performance.now() - start < slice);
    } catch (error) {
      more = false;
      throw error;
    } finally {
      this.took += performance.now() - start;
      if (!more) this.work = undefined;
    }
    if (more) this.next = setTimeout(() => this.advance(work));
    else if (this.stale) {
      this.stale = false;
      this.schedule();
    }
  }

  /** Build from the tiles loaded now; nothing to do when neither they nor the terrain changed. */
  private *rebuild(): Steps<void> {
    const { map, gl } = this;
    const terrain = map?.getTerrain();
    const flat = !terrain;
    const exaggeration = terrain ? (terrain.exaggeration ?? 1) : +this.onFlat;
    if (!map || !(gl || this.onBuilt) || !exaggeration || !map.getSource(this.tiles.source)) return;
    const scope = this.scopeOf(map);
    const { loaded, toMercator } = scope;
    const pieces = this.pieces(scope);
    // The key is in mercator, the origin moves with the map.
    const at = (p: Point) => toMercator(p).map((v) => Math.round(v * 1e8));
    const key = pieces.map((p) => `${this.keyOf(p)}${p.open}${p.missing}${at(p.points[0])},${at(p.points[p.points.length - 1])}`).join(";");
    const rounded = (h: number | undefined) => (h === undefined ? NaN : Math.round(h * 10));
    const lines = this.tiles.lines?.();
    if (
      key === this.key &&
      flat === this.flat &&
      lines === this.lines &&
      (this.remembered || !loaded) &&
      this.asked.every(({ at, height }) => Object.is(rounded(elevation(map, at)), height))
    ) {
      this.settle?.(scope, false);
      this.tiles.names?.settle(false, scope, this.nameTiles(scope));
      return;
    }
    this.key = key;
    this.flat = flat;
    this.remembered = loaded;
    this.asked = [];
    const ground: Ground = (x, y) => {
      if (flat) return 0;
      const at = scope.toLngLat([x, y]);
      const h = elevation(map, at);
      this.asked.push({ at, height: rounded(h) });
      return h === undefined ? undefined : h / exaggeration;
    };
    const source = terrain?.source ?? "";
    if (source !== this.terrain) this.forget();
    this.terrain = source;
    this.lines = lines;
    const built = this.build(pieces, ground, scope);
    const vertices = built instanceof Float32Array ? built : yield* built;
    this.making = this.note(pieces, scope, exaggeration);
    yield;
    const mesh = yield* pack(vertices);
    yield;
    const shorts = new Int16Array(mesh);
    const boxes = yield* boxesOf(new Float32Array(mesh), PACKED_BYTES / 4, 4, (at) => Math.hypot(shorts[at * 2 + 10], shorts[at * 2 + 11]) / GROW_UNIT);
    yield;
    this.settle?.(scope, true);
    yield;
    const ribbons = lines && (yield* ribbonSteps(this.ribbons, lines));
    yield;
    const ribbonBoxes = ribbons && (yield* ribbonBoxesOf(ribbons));
    yield;
    const result: Built = { mesh, boxes, ribbons, ribbonBoxes, origin: toMercator([0, 0]), flat };
    this.finished = this.making;
    if (this.onBuilt) this.onBuilt(result);
    else this.put(result, lines);
    // Last, so that nothing waits for them.
    const { names } = this.tiles;
    if (!names || !this.naming) return;
    yield;
    const { sort, courses, roads } = this.naming;
    yield* names.build(this.id, sort, courses, roads, scope, this.nameTiles(scope));
    yield;
    names.settle(true, scope, this.nameTiles(scope));
  }

  /** Around the middle of the map as it is now. */
  private scopeOf(map: MaplibreMap): Scope {
    const origin = MercatorCoordinate.fromLngLat(map.getCenter());
    const scale = origin.meterInMercatorCoordinateUnits();
    const toMercator = ([x, y]: Point): Point => [origin.x + x * scale, origin.y - y * scale];
    const fromMercator = ([x, y]: Point): Point => [(x - origin.x) / scale, (origin.y - y) / scale];
    return {
      map,
      read: this.readsOf(map),
      loaded: map.areTilesLoaded(),
      flat: !map.getTerrain(),
      toMercator,
      fromMercator,
      toLngLat: (p) => new MercatorCoordinate(...toMercator(p)).toLngLat(),
      // As MercatorCoordinate.fromLngLat, without an object per point.
      toLocal: ([lng, lat]) => [
        ((180 + lng) / 360 - origin.x) / scale,
        (origin.y - (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360) / scale,
      ],
    };
  }

  /** Puts a build on the map; `made` comes with one from elsewhere. */
  private put({ mesh, boxes, ribbons, ribbonBoxes, origin, flat }: Built, lines?: StyleLines, made?: unknown, first?: First) {
    const { map, gl } = this;
    if (!map || !gl) return;
    if (made !== undefined) this.take?.(made);
    if (lines && ribbons) this.ribbonRenderer!.set(ribbons, lines, ribbonBoxes);
    this.putFirst(first, lines);
    this.origin = new MercatorCoordinate(...origin);
    this.drawnFlat = flat;
    this.builds++;
    this.drawn?.();
    this.quads = mesh.byteLength / PACKED_BYTES / 4;
    this.boxes = boxes;
    this.index(gl, this.quads);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer!);
    gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    map.triggerRepaint();
  }

  /** Indices for this many quads: they are the same for all, so the buffer only ever grows. */
  private index(gl: WebGL2RenderingContext, quads: number) {
    if (quads <= this.indexed) return;
    this.indexed = Math.ceil(quads * 1.5);
    const indices = new Uint32Array(this.indexed * QUAD.length);
    for (let i = 0, n = 0; n < this.indexed; n++) for (const corner of QUAD) indices[i++] = n * 4 + corner;
    // It belongs to the vertex array that is bound.
    gl.bindVertexArray(this.vao!);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
  }

  /** The length (m) of a tile's side at a zoom, and of a cell of the terrain drawn in it. */
  protected tileM({ fromMercator }: Scope, zoom: number) {
    return fromMercator([1 / 2 ** zoom, 0])[0] - fromMercator([0, 0])[0];
  }
  protected cellM(scope: Scope, zoom: number) {
    return this.tileM(scope, zoom) / TERRAIN_CELLS;
  }

  protected query(
    { map, read }: Pick<Scope, "map" | "read">,
    filter: FilterSpecification,
    sourceLayer = this.tiles.sourceLayer,
    anyZoom = false,
    source = this.tiles.source,
  ): TileFeature[] {
    if (!map.getSource(source)) return [];
    const whole = (anyZoom ? filter : ["all", [">=", ["zoom"], this.tiles.tileZoom], filter]) as unknown as FilterSpecification;
    const { queries } = read ?? this.readsOf(map);
    const text = JSON.stringify(whole);
    const key = `${source}|${sourceLayer}|${text}`;
    let found = queries.get(key);
    if (!found) {
      found = map.querySourceFeatures(source, { sourceLayer, filter: whole, validate: !checked.has(text) });
      if (checked.size > 200) checked.clear();
      checked.add(text);
      queries.set(key, found);
    }
    return found;
  }

  /** The lines of the last build that take names with them. */
  protected naming?: { sort: NameSort; courses: NameCourse[]; roads: LabelLine[] };

  /** The tiles for {@link Names}. */
  protected nameTiles(scope: Scope): NameTiles {
    return {
      sourceLayer: this.tiles.sourceLayer,
      query: (filter, sourceLayer, anyZoom) => this.query(scope, filter, sourceLayer, anyZoom),
      cut: this.cutter(scope),
      tileM: (zoom) => this.tileM(scope, zoom),
    };
  }

  /** What the style's layers may ask of a feature. */
  protected lookOf({ properties, tile }: TileFeature): Look {
    return { properties: properties ?? {}, tileZoom: tile?.z ?? this.tiles.tileZoom };
  }

  /** Whether a point lies in a lake, a river's bed or the sea, in the tiles loaded now; with `types` only in water of these. */
  protected water(scope: Scope, types?: readonly string[]): (p: Point) => boolean {
    const filter = [
      "all",
      ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon"]]],
      ["!=", ["get", "intermittent"], 1],
      ...(types ? [["in", ["get", "type"], ["literal", types]]] : []),
    ] as never;
    let areas: Area[] | undefined;
    const load = () =>
      this.query(scope, filter, "water").flatMap(({ geometry }) =>
        (geometry.type === "Polygon" ? [geometry.coordinates] : geometry.type === "MultiPolygon" ? geometry.coordinates : []).map((polygon) => {
          const rings = polygon as Point[][];
          let area = waters.get(rings);
          if (!area) waters.set(rings, (area = areaOf(rings)));
          return area;
        }),
      );
    return (p) => {
      areas ??= load();
      if (!areas.length) return false;
      const { lng, lat } = scope.toLngLat(p);
      return areas.some(({ has }) => has([lng, lat]));
    };
  }

  /**
   * Cuts the lines of features at the edges of their tiles: beyond them a tile repeats its neighbours. For features of
   * coarser tiles, too, with a filter by which to find these: something that is in every one of them that matters.
   */
  protected cutter(scope: Scope, coarser?: FilterSpecification): Cutter {
    return coarser ? this.newCutter(scope, coarser) : (scope.cut ??= this.newCutter(scope));
  }
  /** One for all layers that read the same tiles the same way, and every feature only once. */
  private newCutter(scope: Scope, coarser?: FilterSpecification): Cutter {
    const read = scope.read ?? this.readsOf(scope.map);
    const origin = scope.toMercator([0, 0]).join();
    if (read.origin !== origin) read.cuts.clear();
    read.origin = origin;
    const { source, sourceLayer, tileZoom } = this.tiles;
    const key = [this.reach, source, sourceLayer, tileZoom, JSON.stringify(coarser)].join("|");
    let shared = read.cuts.get(key);
    if (!shared) read.cuts.set(key, (shared = { pieces: new WeakMap() }));
    const cut = (shared.cutter ??= this.cutterOf(scope, coarser));
    const known = shared.pieces;
    return (feature, wanted) => {
      if (wanted) return cut(feature, wanted);
      let pieces = known.get(feature);
      if (!pieces) known.set(feature, (pieces = cut(feature)));
      return pieces;
    };
  }
  private cutterOf(scope: Scope, coarser?: FilterSpecification): Cutter {
    const { toLocal, fromMercator } = scope;
    const inTiles = [this.query(scope, ["literal", true] as never), coarser ? this.query(scope, coarser, undefined, true) : []];
    const loaded = new Set(inTiles.flatMap((features) => features.map(({ tile }) => (tile ? `${tile.z}/${tile.x}/${tile.y}` : ""))));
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
    const SIDES = [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ];
    /** What all features of a tile share: whether a coarser one covers it, its box, and on which sides nothing has loaded. */
    const tiles = new Map<string, { covered: boolean; box: [number, number, number, number]; gone: boolean[] }>();
    const tileOf = (tile: { z: number; x: number; y: number }) => {
      const key = `${tile.z}/${tile.x}/${tile.y}`;
      let known = tiles.get(key);
      if (!known) {
        // A coarser tile still there while its children load: the coarser one alone, or the bridge would double.
        let covered = false;
        for (let d = 1; d <= tile.z; d++) covered ||= loaded.has(`${tile.z - d}/${tile.x >> d}/${tile.y >> d}`);
        const size = 1 / 2 ** tile.z;
        const [x0, y1] = fromMercator([tile.x * size, tile.y * size]);
        const [x1, y0] = fromMercator([(tile.x + 1) * size, (tile.y + 1) * size]);
        const gone = SIDES.map(([dx, dy]) => !isLoaded(tile.z, tile.x + dx, tile.y + dy));
        tiles.set(key, (known = { covered, box: [x0, y0, x1, y1], gone }));
      }
      return known;
    };
    return ({ geometry, tile }, wanted) => {
      const pieces: Piece[] = [];
      const known = tile && tileOf(tile);
      if (known?.covered) return pieces;
      for (const line of linesOf(geometry)) {
        const points = line.map(toLocal);
        if (wanted && !wanted(points)) continue;
        if (!known) {
          pieces.push({ points });
          continue;
        }
        const { box, gone } = known;
        const [x0, y0, x1, y1] = box;
        const open = (p: Point) => {
          const gaps = [Math.abs(p[0] - x0), Math.abs(x1 - p[0]), Math.abs(y1 - p[1]), Math.abs(p[1] - y0)];
          return gone[gaps.indexOf(Math.min(...gaps))];
        };
        /** The sides on which the next tile is within reach and has not loaded. */
        const missing = ([x, y]: Point) =>
          `${+(x - x0 < this.reach && gone[0])}${+(x1 - x < this.reach && gone[1])}${+(y1 - y < this.reach && gone[2])}${+(y - y0 < this.reach && gone[3])}`;
        for (const { points: part, cut } of clipLine(points, box)) {
          const ends = [part[0], part[part.length - 1]];
          pieces.push({ points: part, cut, open: [cut[0] && open(ends[0]), cut[1] && open(ends[1])], missing: ends.map(missing).join("") });
        }
      }
      return pieces;
    };
  }
}

/** The lines of a feature, in degrees. */
export function linesOf(geometry: TileFeature["geometry"]): number[][][] {
  return geometry.type === "LineString" ? [geometry.coordinates] : geometry.type === "MultiLineString" ? geometry.coordinates : [];
}
