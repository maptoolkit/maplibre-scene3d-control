import { describe, expect, it } from "vitest";
import { boxesOf, inView, STRETCH } from "../src/inView";
import { finish } from "../src/mesh";

const SIZE = 5;
/** Quads in a row to the east, one per metre and as high as `height`; the fifth float is how far they grow. */
function row(quads: number, height = [0, 0], side = 0) {
  const out = new Float32Array(quads * 4 * SIZE);
  for (let q = 0; q < quads; q++)
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ].forEach(([x, y], k) => out.set([q + x, y, height[0], height[1], side], (q * 4 + k) * SIZE));
  return out;
}
const boxes = (mesh: Float32Array) => finish(boxesOf(mesh, SIZE, 4, (at) => mesh[at + 4]));
/** Shows from `x` to `x + 100` and from -50 to 50, and heights as if they were metres to the north. */
const view = (x: number, height = 0) => Float32Array.from([1 / 50, 0, 0, 0, 0, 1 / 50, 0, 0, 0, height / 50, 0, 0, -(x + 50) / 50, 0, 0, 1]);

describe("the stretches of a mesh in view", () => {
  const quads = 20 * STRETCH + 7;

  it("hold all quads that are in the picture", () => {
    const mesh = boxes(row(quads));
    for (const x of [0, 700, 1234, quads - 50]) {
      const ranges = inView(mesh, quads, view(x), 1, 0);
      expect(ranges).toHaveLength(2);
      const [first, number] = ranges;
      expect(first).toBeLessThanOrEqual(x);
      expect(first + number).toBeGreaterThanOrEqual(Math.min(quads, x + 100));
      expect(number).toBeLessThanOrEqual(3 * STRETCH);
      expect(first + number).toBeLessThanOrEqual(quads);
    }
    expect(inView(mesh, quads, view(-500), 1, 0)).toEqual([]);
    expect(inView(mesh, quads, view(quads + 10), 1, 0)).toEqual([]);
  });

  it("count the exaggeration only for the height that scales with it", () => {
    expect(inView(boxes(row(9, [40, 0])), 9, view(0, 1), 1, 0)).toEqual([0, 9]);
    expect(inView(boxes(row(9, [40, 0])), 9, view(0, 1), 2, 0)).toEqual([]);
    expect(inView(boxes(row(9, [0, 40])), 9, view(0, 1), 2, 0)).toEqual([0, 9]);
  });

  it("take in what becomes wider than it was built", () => {
    const mesh = boxes(row(9, [0, 0], 2));
    expect(inView(mesh, 9, view(20), 1, 0)).toEqual([]);
    expect(inView(mesh, 9, view(20), 1, 6)).toEqual([0, 9]);
  });

  it("are drawn as one where little lies between them", () => {
    const mesh = row(6 * STRETCH);
    for (let v = STRETCH * 4; v < STRETCH * 8; v++) mesh[v * SIZE + 1] = 1000;
    const shown = view(3 * STRETCH - 50);
    shown[0] /= 1000;
    shown[12] = 0;
    expect(inView(boxes(mesh), 6 * STRETCH, shown, 1, 0)).toEqual([0, 6 * STRETCH]);
  });
});
