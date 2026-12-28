import { describe, expect, it } from "vitest";
import { areaOf } from "../src/area";
import { closest, closestWithin, Grid } from "../src/bridges/network";
import type { Point } from "../src/bridges/types";

describe("a polygon asked for points", () => {
  it("knows its bays and holes, also with many edges and of any size", () => {
    const circle = (r: number, n: number): Point[] =>
      Array.from({ length: n + 1 }, (_, i) => [r * Math.cos((i / n) * 2 * Math.PI), r * Math.sin((i / n) * 2 * Math.PI)]);
    for (const scale of [1e-4, 1, 1e4]) {
      const { has } = areaOf([circle(scale, 3000), circle(scale / 2, 7)]);
      expect([0, 0.3, 0.6, 0.99, 1.01].map((r) => has([r * scale * 0.6, r * scale * 0.8]))).toEqual([false, false, true, true, false]);
    }
  });
});

describe("what lies around a point", () => {
  it("is found again after something was added there", () => {
    const grid = new Grid<string>(10);
    grid.add(5, 5, "a");
    expect(grid.near(12, 5)).toEqual(["a"]);
    grid.add(25, 5, "b");
    grid.add(95, 5, "c");
    expect(grid.near(12, 5)).toEqual(["a", "b"]);
    expect(grid.near(92, 5)).toEqual(["c"]);
  });

  it("is as far as `closest` says, unless it is too far", () => {
    const [p, a, b]: Point[] = [
      [3, 4],
      [0, 0],
      [10, 0],
    ];
    const place = ([x, y]: Point) => ({ x, y });
    expect(closestWithin(place(p), place(a), place(b), 4)).toEqual(closest(p, a, b));
    expect(closestWithin(place(p), place(a), place(b), 3.9)).toBeUndefined();
  });
});
