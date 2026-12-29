/**
 * Floats per vertex: x, y, base (scales with the terrain's exaggeration), offset (does not), normal, part, and how it
 * moves when what it belongs to gets a metre wider to each side: x, y, which width.
 */
export const VERTEX_FLOATS = 11;

/** A vertex before it has a normal: `z` in two parts, see VERTEX_FLOATS. */
export type Vertex = [x: number, y: number, base: number, offset: number, growX?: number, growY?: number, width?: number];
export type Vec = [number, number, number];

/** Work in steps: whoever runs it may do something else between two of them. */
export type Steps<T> = Generator<void, T>;

/** All steps at once. */
export function finish<T>(steps: Steps<T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

export class MeshBuilder<Part extends string> {
  private data = new Float32Array(1 << 16);
  private length = 0;

  /** `parts` in the order of their index in the vertices. */
  constructor(private readonly parts: readonly Part[]) {}

  /** Two triangles a-b-c-d, lit from the side `out` points to. */
  quad(a: Vertex, b: Vertex, c: Vertex, d: Vertex, out: Vec, part: Part) {
    // The diagonals: unlike two sides they give a normal when one side has no length.
    const ux = c[0] - a[0];
    const uy = c[1] - a[1];
    const uz = c[2] + c[3] - a[2] - a[3];
    const vx = d[0] - b[0];
    const vy = d[1] - b[1];
    const vz = d[2] + d[3] - b[2] - b[3];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const length = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (length < 1e-6) return;
    const scale = (nx * out[0] + ny * out[1] + nz * out[2] < 0 ? -1 : 1) / length;
    if (this.length + 6 * VERTEX_FLOATS > this.data.length) {
      const grown = new Float32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    const index = this.parts.indexOf(part);
    const x = nx * scale;
    const y = ny * scale;
    const z = nz * scale;
    for (const p of [a, b, c, a, c, d]) this.put(p, x, y, z, index);
  }

  private put(p: Vertex, nx: number, ny: number, nz: number, index: number) {
    const { data } = this;
    let n = this.length;
    data[n++] = p[0];
    data[n++] = p[1];
    data[n++] = p[2];
    data[n++] = p[3];
    data[n++] = nx;
    data[n++] = ny;
    data[n++] = nz;
    data[n++] = index;
    data[n++] = p[4] ?? 0;
    data[n++] = p[5] ?? 0;
    data[n++] = p[6] ?? 0;
    this.length = n;
  }

  /** The vertices so far. */
  result(): Float32Array {
    return this.data.subarray(0, this.length);
  }
}

/**
 * Bytes per vertex on the GPU: x, y, base and offset as floats, the normal and the part as bytes, the way it moves as two
 * shorts, which width as a byte (and three to fill up).
 */
export const PACKED_BYTES = 28;
/** One metre of that way in its shorts. */
export const GROW_UNIT = 4096;
const PACK_STEP = 20_000;

/**
 * The vertices of a {@link MeshBuilder} as the GPU gets them: four for each quad instead of six and each in less space,
 * 25 MB instead of 60 for the bridges of Hong Kong. `QUAD` tells how they make its triangles.
 */
export function* pack(mesh: Float32Array): Steps<ArrayBuffer> {
  const quads = mesh.length / VERTEX_FLOATS / 6;
  const buffer = new ArrayBuffer(quads * 4 * PACKED_BYTES);
  const floats = new Float32Array(buffer);
  const shorts = new Int16Array(buffer);
  const bytes = new Int8Array(buffer);
  let to = 0;
  for (let quad = 0; quad < quads; quad++) {
    if (quad % PACK_STEP === PACK_STEP - 1) yield;
    for (const corner of CORNERS) {
      const from = (quad * 6 + corner) * VERTEX_FLOATS;
      for (let i = 0; i < 4; i++) floats[to / 4 + i] = mesh[from + i];
      for (let i = 0; i < 3; i++) bytes[to + 16 + i] = Math.round(mesh[from + 4 + i] * 127);
      bytes[to + 19] = mesh[from + 7];
      for (let i = 0; i < 2; i++) shorts[to / 2 + 10 + i] = Math.max(-32768, Math.min(32767, Math.round(mesh[from + 8 + i] * GROW_UNIT)));
      bytes[to + 24] = mesh[from + 10];
      to += PACKED_BYTES;
    }
  }
  return buffer;
}
/** Where a, b, c and d are in the six vertices of a quad, and the six in the four. */
const CORNERS = [0, 1, 2, 5] as const;
export const QUAD = [0, 1, 2, 0, 2, 3] as const;

/** A square bar from `p` to `q`, `a` and `b` being half its thickness in two directions. */
export function bar<Part extends string>(mesh: MeshBuilder<Part>, p: Vertex, q: Vertex, a: Vec, b: Vec, part: Part) {
  const corner = (v: Vertex, i: number, j: number): Vertex => [v[0] + a[0] * i + b[0] * j, v[1] + a[1] * i + b[1] * j, v[2], v[3] + a[2] * i + b[2] * j];
  for (const s of [1, -1]) {
    mesh.quad(corner(p, s, -1), corner(q, s, -1), corner(q, s, 1), corner(p, s, 1), [a[0] * s, a[1] * s, a[2] * s], part);
    mesh.quad(corner(p, -1, s), corner(q, -1, s), corner(q, 1, s), corner(p, 1, s), [b[0] * s, b[1] * s, b[2] * s], part);
  }
}
