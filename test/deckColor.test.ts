import { describe, expect, it } from "vitest";
import type { Map as MaplibreMap } from "maplibre-gl";
import { BridgeAreaColor } from "../src/bridges/deckColor";

type Layer = { id: string; type: string; paint?: Record<string, unknown> };
const mapOf = (layers: Layer[]) =>
  ({
    getLayer: (id: string) => layers.find((l) => l.id === id),
    getLayersOrder: () => layers.map(({ id }) => id),
    getPaintProperty: (id: string, name: string) => layers.find((l) => l.id === id)?.paint?.[name],
  }) as unknown as MaplibreMap;
const rgb = (color: number[] | undefined) => color?.map((c) => Math.round(c * 255));
const area = (paint: Record<string, unknown>): Layer => ({ id: "road_bridge_area", type: "fill", paint });

describe("BridgeAreaColor", () => {
  it("is the layer's colour", () => {
    expect(rgb(new BridgeAreaColor(mapOf([area({ "fill-color": "hsl(45, 5%, 77%)" })])).at(16, {}))).toEqual([199, 198, 193]);
  });

  it("is what a translucent layer looks like over the background", () => {
    const background = { id: "background", type: "background", paint: { "background-color": "#000000" } };
    const at = (paint: Record<string, unknown>) => rgb(new BridgeAreaColor(mapOf([background, area(paint)])).at(16, {}));
    expect(at({ "fill-color": "rgba(200, 100, 50, 0.5)" })).toEqual([100, 50, 25]);
    expect(at({ "fill-color": "rgb(200, 100, 50)", "fill-opacity": 0.5 })).toEqual([100, 50, 25]);
  });

  it("follows the zoom, the global state and a changed style", () => {
    const paint: Record<string, unknown> = { "fill-color": ["interpolate", ["linear"], ["zoom"], 14, "#000000", 16, "#ffffff"] };
    const color = new BridgeAreaColor(mapOf([area(paint)]));
    expect(rgb(color.at(14, {}))).toEqual([0, 0, 0]);
    expect(rgb(color.at(16, {}))).toEqual([255, 255, 255]);
    paint["fill-color"] = ["case", ["global-state", "night"], "#111111", "#eeeeee"];
    color.changed();
    expect(rgb(color.at(16, { night: true }))).toEqual([17, 17, 17]);
    expect(rgb(color.at(16, { night: false }))).toEqual([238, 238, 238]);
  });

  it("is undefined without the layer or its colour", () => {
    expect(new BridgeAreaColor(mapOf([])).at(16, {})).toBeUndefined();
    expect(new BridgeAreaColor(mapOf([area({ "fill-pattern": "stripes" })])).at(16, {})).toBeUndefined();
  });
});
