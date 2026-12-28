import { describe, expect, it } from "vitest";
import type { LiftedPoint } from "../src/appLines/onDecks";
import { symbolsOn } from "../src/appLines/symbols";
import { DENSEST_ZOOM, ICON_REACH_M } from "../src/bridges/labels";

/** Along x, 5 m above a ground of 100 m. */
const deck = (from: number, to: number) => [from, (from + to) / 2, to].map((x) => ({ x, y: 0, base: 100, offset: 5, at: x }) as LiftedPoint);
const middles = (symbols: ReturnType<typeof symbolsOn>) => symbols.map(({ points }) => (points[0][0] + points[points.length - 1][0]) / 2);

describe("symbolsOn", () => {
  it("puts symbols in the middle and at every step, off the ends", () => {
    const symbols = symbolsOn(deck(0, 200), 40, 1, false);
    expect(middles(symbols)).toEqual([20, 60, 100, 140, 180]);
    for (const { points } of symbols) expect(points[points.length - 1][0] - points[0][0]).toBeCloseTo(2 * ICON_REACH_M);
  });

  it("shows the more of them the closer the map, at the distance they have on the ground", () => {
    const symbols = symbolsOn(deck(0, 1000), 25, 1, false);
    for (const zoom of [14, 15, 16, 17, 18]) {
      const at = middles(symbols.filter((s) => s.zoom <= zoom));
      const step = 25 * 2 ** (DENSEST_ZOOM - zoom);
      for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBe(step);
      expect(at.length).toBeGreaterThanOrEqual(Math.floor(1000 / step) - 1);
    }
  });

  it("waits for a closer map on a short bridge", () => {
    const zoomOf = (length: number) => Math.min(...symbolsOn(deck(0, length), 25, 1, false).map(({ zoom }) => zoom));
    expect(zoomOf(400)).toBeLessThan(zoomOf(100));
    expect(zoomOf(100)).toBeLessThan(zoomOf(20));
    expect(symbolsOn(deck(0, 1), 25, 1, false)).toEqual([]);
  });

  it("lies on the deck, whose ground the map exaggerates", () => {
    expect(symbolsOn(deck(0, 20), 40, 1, false)[0].height).toBe(105.1);
    expect(symbolsOn(deck(0, 20), 40, 2, false)[0].height).toBe(205.1);
  });
});
