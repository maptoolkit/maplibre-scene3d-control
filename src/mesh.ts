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
    const [ux, uy, uz] = [c[0] - a[0], c[1] - a[1], c[2] + c[3] - a[2] - a[3]];
    const [vx, vy, vz] = [d[0] - b[0], d[1] - b[1], d[2] + d[3] - b[2] - b[3]];
    const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const length = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (length < 1e-6) return;
    const scale = (nx * out[0] + ny * out[1] + nz * out[2] < 0 ? -1 : 1) / length;
    if (this.length + 6 * VERTEX_FLOATS > this.data.length) {
      const grown = new Float32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    const index = this.parts.indexOf(part);
    const normal: Vec = [nx * scale, ny * scale, nz * scale];
    this.put(a, normal, index);
    this.put(b, normal, index);
    this.put(c, normal, index);
    this.put(a, normal, index);
    this.put(c, normal, index);
    this.put(d, normal, index);
  }

  private put(p: Vertex, normal: Vec, index: number) {
    const { data } = this;
    let n = this.length;
    data[n++] = p[0];
    data[n++] = p[1];
    data[n++] = p[2];
    data[n++] = p[3];
    data[n++] = normal[0];
    data[n++] = normal[1];
    data[n++] = normal[2];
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

/** A square bar from `p` to `q`, `a` and `b` being half its thickness in two directions. */
export function bar<Part extends string>(mesh: MeshBuilder<Part>, p: Vertex, q: Vertex, a: Vec, b: Vec, part: Part) {
  const corner = (v: Vertex, i: number, j: number): Vertex => [v[0] + a[0] * i + b[0] * j, v[1] + a[1] * i + b[1] * j, v[2], v[3] + a[2] * i + b[2] * j];
  for (const s of [1, -1]) {
    mesh.quad(corner(p, s, -1), corner(q, s, -1), corner(q, s, 1), corner(p, s, 1), [a[0] * s, a[1] * s, a[2] * s], part);
    mesh.quad(corner(p, -1, s), corner(q, -1, s), corner(q, 1, s), corner(p, 1, s), [b[0] * s, b[1] * s, b[2] * s], part);
  }
}
