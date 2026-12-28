import { describe, expect, it } from "vitest";
import type { Map as MaplibreMap } from "maplibre-gl";
import { BridgeLayer } from "../src/bridges/BridgeLayer";
import { BridgeAreaColor } from "../src/bridges/deckColor";
import { BRIDGE_PARTS } from "../src/bridges/frames";
import { BRIDGE_COLORS, BRIDGE_PROFILES, partColors, type BridgeColors, type BridgeKind, type BridgeProfile } from "../src/bridges/types";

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

describe("the decks of all kinds of bridges", () => {
  const surfaces = (Object.values(BRIDGE_PROFILES) as BridgeProfile[]).flatMap(({ surface, ramp }) => [surface, ...(ramp ? [ramp.surface] : [])]);
  // What style-family writes into the scene of a style, one colour per kind of way.
  const ofStyle = { motorway: "#7a8dc6", ramp: "#ffffff", ballast: "#d1ccc2", path: "#cdd0da", rail: "#c5a23a" };

  it("have the colour of the style's bridge areas, whatever the scene names per kind", () => {
    const areaColor = new BridgeAreaColor(mapOf([area({ "fill-color": "rgb(200, 100, 50)" })]));
    const kinds = Object.keys(BRIDGE_PROFILES) as BridgeKind[];
    const layer = new BridgeLayer({ id: "b", source: "mtk", sourceLayer: "road", tileZoom: 14, kinds, colors: ofStyle as BridgeColors, areaColor });
    const own = new Float32Array(BRIDGE_PARTS.length * 4);
    const colors = (layer as unknown as { recolor: (own: Float32Array, zoom: number, state: object) => Float32Array }).recolor(own, 16, {});
    for (const part of surfaces) expect(rgb([...colors.slice(BRIDGE_PARTS.indexOf(part) * 4, BRIDGE_PARTS.indexOf(part) * 4 + 3)])).toEqual([200, 100, 50]);
  });

  it("have one colour also without that layer, and with `deck`", () => {
    const colorsOf = (colors?: BridgeColors) => new Set(surfaces.map((part) => partColors(colors)[part] ?? BRIDGE_COLORS[part]));
    expect([...colorsOf()]).toEqual(["hsl(45, 5%, 77%)"]);
    expect([...colorsOf(ofStyle as BridgeColors)]).toEqual(["hsl(45, 5%, 77%)"]);
    expect([...colorsOf({ ...ofStyle, deck: "#123456" } as BridgeColors)]).toEqual(["#123456"]);
  });
});
