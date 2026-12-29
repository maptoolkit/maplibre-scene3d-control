import type { Steps } from "./mesh";

/** So many quads of a mesh share a box: it is built bridge by bridge, so those in a row lie close together. */
export const STRETCH = 128;
/** What lies between two stretches in view is drawn with them if it is no more than so many: a draw call costs more. */
const GAP = 4;
/** Per box: x, y, height that scales with the exaggeration and height that does not, the least and the most of each; the longest way to the side. */
export const BOX_FLOATS = 9;
/** For the rounding on the GPU (m). */
const PAD = 0.5;
/** So many boxes are made at a time. */
const STEP_BOXES = 500;

/**
 * The boxes around the stretches of a mesh whose vertices begin with the four floats of their position: `size` floats each,
 * `corners` to a quad. `sideOf` tells how far (m) the vertex at an offset moves for each metre its line is wider.
 */
export function* boxesOf(vertices: Float32Array, size: number, corners: number, sideOf: (at: number) => number): Steps<Float32Array> {
  const step = STRETCH * corners * size;
  const boxes = new Float32Array(Math.ceil(vertices.length / step) * BOX_FLOATS);
  for (let from = 0, b = 0; from < vertices.length; from += step, b += BOX_FLOATS) {
    if (b % (STEP_BOXES * BOX_FLOATS) === (STEP_BOXES - 1) * BOX_FLOATS) yield;
    for (let k = 0; k < 4; k++) {
      boxes[b + k * 2] = Infinity;
      boxes[b + k * 2 + 1] = -Infinity;
    }
    for (let at = from, end = Math.min(vertices.length, from + step); at < end; at += size) {
      for (let k = 0; k < 4; k++) {
        const v = vertices[at + k];
        if (v < boxes[b + k * 2]) boxes[b + k * 2] = v;
        if (v > boxes[b + k * 2 + 1]) boxes[b + k * 2 + 1] = v;
      }
      boxes[b + 8] = Math.max(boxes[b + 8], sideOf(at));
    }
  }
  return boxes;
}

/** Which quads of `count` to draw, as start and number by turns: those whose boxes `matrix` shows; `reach`: how far (m) their lines go to the side. */
export function inView(boxes: Float32Array, count: number, matrix: Float32Array, exaggeration: number, reach: number): number[] {
  // For the four sides of the screen what of a place in space is above 0 inside, and how much a metre can change that.
  const planes = [0, 1].flatMap((row) =>
    [1, -1].map((sign) => {
      const [x, y, h, one] = [0, 4, 8, 12].map((column) => matrix[column + 3] + sign * matrix[column + row]);
      const metre = [0, 4, 8].reduce((sum, column) => sum + Math.abs(matrix[column + 3]) + Math.abs(matrix[column + row]), 0);
      return { x, y, h, one, metre };
    }),
  );
  const ranges: number[] = [];
  const most = (factor: number, at: number) => Math.max(factor * boxes[at], factor * boxes[at + 1]);
  for (let b = 0, first = 0; b < boxes.length; b += BOX_FLOATS, first += STRETCH) {
    const pad = PAD + boxes[b + 8] * reach;
    // Something not a number counts as in view.
    if (planes.some(({ x, y, h, one, metre }) => most(x, b) + most(y, b + 2) + most(h * exaggeration, b + 4) + most(h, b + 6) + one + metre * pad < 0))
      continue;
    const n = ranges.length;
    const number = Math.min(STRETCH, count - first);
    if (n && first - (ranges[n - 2] + ranges[n - 1]) <= GAP * STRETCH) ranges[n - 1] = first + number - ranges[n - 2];
    else ranges.push(first, number);
  }
  return ranges;
}
