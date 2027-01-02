import type { Map as MaplibreMap } from "maplibre-gl";
import { PROJECT, type Globe } from "./globe";
import { BOX_FLOATS, boxesOf, inView } from "./inView";
import type { Steps } from "./mesh";
import { RIBBON_FLOATS, TEXELS, type StyleLines } from "./styleLines";

/** On a globe a float holds the depth of the terrain only to about 3 % of the distance: MapLibre works it out from the middle of the earth. */
const GLOBE_DEPTH = 0.04;

/** So much faster than the ground goes up from the middle of the map a line gets wider at the most, see `widerAt`. */
const STEEPEST = "4.0";

const VERTEX = `#version 300 es
in vec4 a_position; // x, y, height that scales with the exaggeration, height that does not
in vec4 a_line; // to the side (2), along, side
in vec4 a_look; // row of the table, reach on a deck (0: none, below 0: turned to the viewer, -1 and as much less as its depth is nearer (m)), rise per metre of these, else how much farther (m) the depth is, 1 on a deck as wide as the lines or below 0: as deep (m) under the ground
uniform mat4 u_matrix;
uniform float u_exaggeration;
uniform vec3 u_through; // how much nearer the depth is, what turns that into depth, and how long a metre is
uniform vec2 u_heights; // of the camera and of the middle of the map (m)
uniform highp sampler2D u_table;
uniform highp sampler2D u_ground; // the depth of the terrain, as MapLibre packs it
uniform float u_seen; // the depth of what is infinitely far away, 0 without that texture
${PROJECT}
flat out vec4 v_color;
flat out vec4 v_shape;
flat out vec4 v_dashes;
flat out vec4 v_more;
flat out float v_reach;
out vec2 v_at; // along, across
out float v_horizon; // below 0 behind it
out float v_wider; // see widerAt, as a power of two
/**
 * Deep under the ground a line is much farther away than the ground that is seen in the same place, and would get thinner
 * and thinner the closer one gets to that. It is as much wider as it takes to look like a line up there: MapLibre has drawn
 * how far away that is. Toward the mouth it goes over into its own width, or a tunnel behind the next hill would look huge.
 * Without that texture the ground is taken to go straight from the height in the middle of the map, below the camera, to
 * the one above the line, but no higher than the former.
 */
float widerAt(vec4 at, float deep) {
  float above = max(u_heights.x - u_heights.y, 1.0);
  vec4 seen = u_matrix * at;
  if (u_seen > 0.0 && seen.w > 0.0) {
    vec4 ground = textureLod(u_ground, clamp(seen.xy / seen.w * 0.5 + 0.5, 0.0, 1.0), 0.0);
    float toSky = u_seen - dot(ground, vec4(1.0 / 16777216.0, 1.0 / 65536.0, 1.0 / 256.0, 1.0));
    if (toSky > 0.0) return clamp(seen.w * toSky / -u_through.y, 1.0, 1.0 + deep * ${STEEPEST} / above);
  }
  return 1.0 + max(min(deep, u_heights.y - at.z), 0.0) / above;
}
void main() {
  int row = int(a_look.x + 0.5);
  v_color = texelFetch(u_table, ivec2(0, row), 0);
  v_shape = texelFetch(u_table, ivec2(1, row), 0);
  v_dashes = texelFetch(u_table, ivec2(2, row), 0);
  v_more = texelFetch(u_table, ivec2(3, row), 0);
  v_reach = a_look.y;
  bool hidden = v_color.a == 0.0 || ((v_reach > 0.0 || a_look.w > 0.5) && v_more.z > 0.5);
  float across = v_shape.x * 1.15 + 0.1; // some room for the smooth edge
  v_at = vec2(a_line.z, across * a_line.w);
  vec4 at = vec4(a_position.xy, a_position.z * u_exaggeration + a_position.w, 1.0);
  float wider = a_look.w < 0.0 ? widerAt(at, -a_look.w * u_exaggeration) : 1.0;
  v_wider = log2(wider);
  vec2 side = a_line.xy * (v_at.y - v_shape.w) * wider;
  v_horizon = 1.0;
  if (hidden) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  else if (v_reach < 0.0) {
    // Across the line as the screen shows it. A metre at depth w is as long as the rows of the matrix over w.
    gl_Position = project(at, v_horizon);
    vec4 way = vec4(a_line.y, -a_line.x, a_look.z * length(a_line.xy), 0.0);
    float there;
    vec4 ahead = u_transition > 0.0 ? (project(at + way * 100.0, there) - gl_Position) / 100.0 : u_matrix * way;
    vec2 metre = vec2(length(vec3(u_matrix[0].x, u_matrix[1].x, u_matrix[2].x)), length(vec3(u_matrix[0].y, u_matrix[1].y, u_matrix[2].y)));
    vec2 along = (ahead.xy * gl_Position.w - gl_Position.xy * ahead.w) / metre;
    float size = length(along);
    if (size > 0.0) gl_Position.xy += vec2(-along.y, along.x) / size * (v_at.y - v_shape.w) * metre;
  } else gl_Position = project(at + vec4(side * widthOf(at.xy), 0.0, 0.0), v_horizon);
  // The place on the screen stays, only the depth is that of a point nearer to the camera, or farther away.
  float farther = (v_reach < 0.0 ? v_reach + 1.0 : a_look.z) * u_through.z;
  float nearer = min(u_through.x - farther + u_transition * ${GLOBE_DEPTH} * gl_Position.w, max(gl_Position.w, 0.0) * 0.5);
  if (nearer != 0.0 && gl_Position.w > 0.0) gl_Position.z += u_through.y * nearer / (gl_Position.w - nearer);
}`;
const FRAGMENT = `#version 300 es
precision highp float;
flat in vec4 v_color;
flat in vec4 v_shape;
flat in vec4 v_dashes;
flat in vec4 v_more;
flat in float v_reach;
in vec2 v_at;
in float v_horizon;
in float v_wider;
uniform float u_opacity;
out vec4 color;
// How far a point along the line is from the next dash; negative inside one.
float toDash(float from, float dash, float at) { return max(from - at, at - from - dash); }
void main() {
  float across = abs(v_at.y);
  vec2 pixel = max(fwidth(v_at), vec2(1e-4)); // before any branch
  // The dashes grow in steps: they start at the end of the line, and would run along it with every change.
  float longer = exp2(floor(v_wider + 0.5));
  pixel.x /= longer;
  if (v_horizon < 0.0) discard;
  if (v_reach > 0.0 && abs(v_at.y - v_shape.w) > v_reach) discard;
  float blur = v_shape.z + pixel.y;
  float alpha = clamp((v_shape.x + pixel.y * 0.5 - across) / blur, 0.0, 1.0);
  if (v_shape.y > 0.0) alpha *= clamp((across - v_shape.y + pixel.y * 0.5) / blur, 0.0, 1.0);
  float period = v_more.x;
  if (period > 0.0) {
    float at = mod(v_at.x / longer, period);
    float second = v_dashes.x + v_dashes.y;
    float d = min(toDash(0.0, v_dashes.x, at), toDash(period, v_dashes.x, at));
    if (v_dashes.z > 0.0) d = min(d, toDash(second, v_dashes.z, at));
    // The end of the last dash of the period before.
    d = min(d, at + period - (v_dashes.z > 0.0 ? second + v_dashes.z : v_dashes.x));
    float dash;
    if (v_more.y > 0.5) dash = clamp((v_shape.x - length(vec2(max(d, 0.0), across))) / max(pixel.x, pixel.y) + 0.5, 0.0, 1.0);
    else dash = clamp(0.5 - d / pixel.x, 0.0, 1.0);
    // Dashes smaller than a pixel become an even tone.
    alpha *= mix(dash, (v_dashes.x + v_dashes.z) / period, clamp(pixel.x * 2.0 / period - 0.5, 0.0, 1.0));
  }
  if (alpha <= 0.0) discard;
  color = v_color * alpha * u_opacity;
}`;

/** How a layer wants its ribbons: under the ground they show only where something hides them. */
export interface RibbonDraw {
  matrix: Float32Array;
  /** Where the map is not flat, see `viewAround`. */
  globe?: Globe;
  exaggeration: number;
  zoom: number;
  latitude: number;
  globalState: Record<string, unknown>;
  opacity: number;
  buried: boolean;
  /** What is no farther than this (m) in front of a line does not hide it. */
  through?: number;
  /** How high (m) the ground is in the middle of the map, as it is drawn: for what lies deep below. */
  centre?: number;
  /** The texture in which MapLibre keeps how far away the terrain is. */
  ground?: WebGLTexture;
}

/** The depth of the terrain in this frame: MapLibre draws it before all layers, for its symbols. */
export function groundOf(map: MaplibreMap): WebGLTexture | undefined {
  return (map.terrain as unknown as { _fboDepthTexture?: { texture?: WebGLTexture } } | undefined)?._fboDepthTexture?.texture;
}

/** For `u_through`: the depth of a point at distance w is a + b / w; the distances are in pixels. */
function throughOf(m: Float32Array, metres: number): [number, number, number, number] {
  const size = Math.hypot(m[3], m[7], m[11]);
  const a = (m[2] * m[3] + m[6] * m[7] + m[10] * m[11]) / (size * size);
  return [metres * size, m[14] - a * m[15], size, a];
}

/** How high (m) the camera is: where the matrix puts a point into the middle of the screen, and into the camera. */
export function cameraHeight(m: ArrayLike<number>): number {
  // The place that three rows of the matrix turn into 0, by Cramer's rule.
  const column = (c: number) => [m[c * 4], m[c * 4 + 1], m[c * 4 + 3]];
  const [x, y, h, one] = [0, 1, 2, 3].map(column);
  const volume = (a: number[], b: number[], c: number[]) =>
    a[0] * (b[1] * c[2] - b[2] * c[1]) - b[0] * (a[1] * c[2] - a[2] * c[1]) + c[0] * (a[1] * b[2] - a[2] * b[1]);
  return -volume(x, y, one) / volume(x, y, h);
}

/** The ground may be closer than in the middle of the map: so much wider than there a line may be (to find what is in view). */
const WIDEST = 2;
/** The two triangles of a stretch of a ribbon. */
const CORNERS = 6;
export const ribbonBoxesOf = (vertices: Float32Array): Steps<Float32Array> =>
  boxesOf(vertices, RIBBON_FLOATS, CORNERS, (at) => Math.hypot(vertices[at + 4], vertices[at + 5]));

/** How far (m) the lines of the table go to the side, see `across` in the shader. */
function reachOf(table: Float32Array) {
  let most = 0;
  for (let at = 4; at < table.length; at += TEXELS * 4) most = Math.max(most, table[at] * 1.15 + 0.1 + Math.abs(table[at + 3]));
  return most;
}

/** Draws the ribbons of `buildRibbons` as the style draws its lines, with widths and colours of the map's zoom. */
export class RibbonRenderer {
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly buffer: WebGLBuffer;
  private readonly texture: WebGLTexture;
  private lines?: StyleLines;
  private count = 0;
  /** For which zoom the table on the GPU is. */
  private shown = "";
  private boxes?: Float32Array;
  private reach = 0;
  /** The lowest point (m), without the exaggeration. */
  private lowest = Infinity;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    id: string,
    /** Another one with the same program. */
    private readonly shared?: RibbonRenderer,
  ) {
    this.program = shared?.program ?? this.link(id);
    this.texture = gl.createTexture()!;
    this.buffer = gl.createBuffer()!;
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    for (const [name, size, offset] of [
      ["a_position", 4, 0],
      ["a_line", 4, 4],
      ["a_look", 4, 8],
    ] as const) {
      const location = gl.getAttribLocation(this.program, name);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, RIBBON_FLOATS * 4, offset * 4);
    }
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  private link(id: string): WebGLProgram {
    const { gl } = this;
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
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) console.error(`Scene3dControl: ${id} line shader`, gl.getProgramInfoLog(program));
    return program;
  }

  /** Whether it has anything to draw. */
  get isUsed() {
    return this.count > 0;
  }
  clear() {
    this.count = 0;
  }

  /** `boxes`: to draw only what is in view. */
  set(vertices: Float32Array, lines: StyleLines, boxes?: Float32Array) {
    const { gl } = this;
    this.lines = lines;
    this.boxes = boxes;
    this.count = vertices.length / RIBBON_FLOATS;
    this.shown = "";
    this.lowest = Infinity;
    if (boxes) for (let b = 0; b < boxes.length; b += BOX_FLOATS) this.lowest = Math.min(this.lowest, boxes[b + 4]);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  draw({ matrix, globe, exaggeration, zoom, latitude, globalState, opacity, buried, through = 0, centre = 0, ground }: RibbonDraw) {
    const { gl, program, lines } = this;
    if (!lines || !this.count || !(opacity > 0)) return;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    const shown = `${zoom}|${lines.usesState ? JSON.stringify(globalState) : ""}`;
    if (shown !== this.shown) {
      this.shown = shown;
      const table = lines.table(zoom, latitude, globalState);
      this.reach = reachOf(table);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, TEXELS, lines.size, 0, gl.RGBA, gl.FLOAT, table);
      for (const [name, value] of [
        [gl.TEXTURE_MIN_FILTER, gl.NEAREST],
        [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
        [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
        [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
      ])
        gl.texParameteri(gl.TEXTURE_2D, name, value);
    }
    const camera = buried ? cameraHeight(matrix) : 0;
    const widest = !buried ? 1 : Math.max(1, (WIDEST * (camera - this.lowest * exaggeration)) / Math.max(camera - centre, 1));
    // The planes of the view are those of the flat map.
    const ranges = this.boxes && !globe ? inView(this.boxes, this.count / CORNERS, matrix, exaggeration, this.reach * widest) : [0, this.count / CORNERS];
    if (!ranges.length) return;
    gl.useProgram(program);
    const uniform = (name: string) => gl.getUniformLocation(program, name);
    gl.uniformMatrix4fv(uniform("u_matrix"), false, matrix);
    gl.uniform1f(uniform("u_transition"), globe?.transition ?? 0);
    if (globe) {
      gl.uniformMatrix4fv(uniform("u_globe"), false, globe.matrix);
      gl.uniform4f(uniform("u_origin"), ...globe.origin);
      gl.uniform4f(uniform("u_horizon"), ...globe.horizon);
    }
    gl.uniform1f(uniform("u_exaggeration"), exaggeration);
    gl.uniform1f(uniform("u_opacity"), opacity);
    const [nearer, toDepth, metre, farthest] = throughOf(matrix, through);
    gl.uniform3f(uniform("u_through"), nearer, toDepth, metre);
    gl.uniform2f(uniform("u_heights"), camera, centre);
    gl.uniform1i(uniform("u_table"), 0);
    gl.uniform1i(uniform("u_ground"), 1);
    // On a globe that depth is another one, and the view from so far up that the other way will do.
    const isSeen = buried && !!ground && !globe;
    gl.uniform1f(uniform("u_seen"), isSeen ? farthest : 0);
    if (isSeen) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, ground);
      gl.activeTexture(gl.TEXTURE0);
    }
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    if (buried)
      gl.depthFunc(globe ? gl.ALWAYS : gl.GREATER); // see GLOBE_DEPTH
    else {
      // On top of the deck they lie on.
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(-2, -4);
    }
    gl.bindVertexArray(this.vao);
    for (let i = 0; i < ranges.length; i += 2) gl.drawArrays(gl.TRIANGLES, ranges[i] * CORNERS, ranges[i + 1] * CORNERS);
    gl.bindVertexArray(null);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
  }

  remove() {
    const { gl } = this;
    if (!this.shared) gl.deleteProgram(this.program);
    gl.deleteBuffer(this.buffer);
    gl.deleteVertexArray(this.vao);
    gl.deleteTexture(this.texture);
    this.count = 0;
  }
}
