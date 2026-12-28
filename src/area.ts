import type { Point } from "./bridges/types";

/** The edges of a polygon are looked up by rows, about this many in each and no more rows than that. */
const EDGES_PER_ROW = 4;
const ROWS_MAX = 512;

export interface Area {
  box: [number, number, number, number];
  has: (p: Point) => boolean;
}

/** Whether a point lies in a polygon. It is asked for many points: only the edges at the height of one count. */
export function areaOf(rings: Point[][]): Area {
  const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of rings[0]) {
    if (x < box[0]) box[0] = x;
    if (y < box[1]) box[1] = y;
    if (x > box[2]) box[2] = x;
    if (y > box[3]) box[3] = y;
  }
  const count = Math.max(1, Math.min(ROWS_MAX, Math.ceil(rings.reduce((sum, ring) => sum + ring.length, 0) / EDGES_PER_ROW)));
  const size = (box[3] - box[1]) / count || 1;
  const row = (y: number) => Math.max(0, Math.min(count - 1, Math.floor((y - box[1]) / size)));
  let rows: [a: Point, b: Point][][] | undefined;
  const index = () => {
    const out: [Point, Point][][] = Array.from({ length: count }, () => []);
    for (const ring of rings)
      for (let i = 1; i < ring.length; i++) {
        const [a, b] = [ring[i - 1], ring[i]];
        const to = row(Math.max(a[1], b[1]));
        for (let r = row(Math.min(a[1], b[1])); r <= to; r++) out[r].push([a, b]);
      }
    return out;
  };
  return {
    box,
    has: ([x, y]) => {
      if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) return false;
      let inside = false;
      for (const [a, b] of (rows ??= index())[row(y)]) if (a[1] > y !== b[1] > y && x < a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0])) inside = !inside;
      return inside;
    },
  };
}
