import { afterEach, describe, expect, it, vi } from "vitest";
import type { Map as MaplibreMap, SymbolLayerSpecification } from "maplibre-gl";
import { blendProjection, canLiftSymbols, LineHeights, LineLabels, liftSymbols } from "../src/lineLabels";
import { LABEL_HEIGHT, LABEL_KIND, type DeckLabels } from "../src/bridges/labels";
import { NAME_FROM, NAME_LAYER, NAME_SORT, NAME_TO } from "../src/names";
import { closest } from "../src/bridges/network";
import { MercatorCoordinate } from "../src/mercator";

const line = (coordinates: number[][], properties: Record<string, unknown> = {}): DeckLabels["features"][number] => ({
  type: "Feature",
  properties,
  geometry: { type: "LineString", coordinates },
});
const labelsOf = (...features: DeckLabels["features"]): DeckLabels => ({ type: "FeatureCollection", features });
const at = (lng: number, lat: number) => {
  const { x, y } = MercatorCoordinate.fromLngLat({ lng, lat });
  return [x, y] as const;
};

describe("LineHeights", () => {
  it("gives the height on the nearest line, between its points too, and none far from all", () => {
    const heights = new LineHeights(
      labelsOf(
        line([
          [10, 47, 1000],
          [10.02, 47, 1200],
        ]),
        line([
          [10, 47.0005, 500],
          [10.02, 47.0005, 500],
        ]),
      ),
    );
    expect(heights.at(...at(10.01, 47))).toBeCloseTo(1100, 0);
    expect(heights.at(...at(10.01, 47.0005))).toBe(500);
    expect(heights.at(...at(10.01, 47.1))).toBeUndefined();
  });

  it("finds the nearest of many lines wherever it is asked, as if it went through all", () => {
    const wave = (n: number) => Array.from({ length: 30 }, (_, i) => [10 + i * 0.0004, 47 + n * 0.0001 + 0.0003 * Math.sin(i * (n + 1)), 100 * n + i]);
    const lines = Array.from({ length: 12 }, (_, n) => wave(n));
    const heights = new LineHeights(labelsOf(...lines.map((points) => line(points))));
    for (let k = 0; k < 400; k++) {
      const [x, y] = at(10 + ((k * 37) % 400) * 0.00003, 46.9997 + ((k * 61) % 400) * 0.000005);
      let [least, height] = [Infinity, 0];
      for (const points of lines)
        for (let i = 1; i < points.length; i++) {
          const [a, b] = [points[i - 1], points[i]].map(([lng, lat]) => at(lng, lat));
          const { d, t } = closest([x, y], [...a], [...b]);
          if (d < least) [least, height] = [d, points[i - 1][2] + (points[i][2] - points[i - 1][2]) * t];
        }
      expect(heights.at(x, y)).toBeCloseTo(height, 6);
    }
  });
});

/** The inner parts of MapLibre that are used. */
function inner() {
  const seen: { layer: string; depth: unknown }[] = [];
  const tileID = { key: "t", wrap: 0, canonical: { z: 0, x: 0, y: 0 } };
  const other = { key: "t", wrap: 0, canonical: { z: 0, x: 0, y: 0 } };
  class Terrain {
    _fboDepthTexture: unknown = "ground";
    getElevation(...where: unknown[]) {
      return where.length && 7;
    }
  }
  const terrain = new Terrain();
  const gl = {
    ...{ TEXTURE_2D: 1, TEXTURE_BINDING_2D: 2, RGBA: 3, UNSIGNED_BYTE: 4, NEAREST: 5, TEXTURE_MIN_FILTER: 6, TEXTURE_MAG_FILTER: 7 },
    createTexture: () => ({}),
    isTexture: () => true,
    getParameter: () => null,
    bindTexture: vi.fn(),
    texImage2D: vi.fn(),
    texParameteri: vi.fn(),
    deleteTexture: vi.fn(),
  };
  const render = (_: unknown, __: unknown, layer: { id: string }) => void seen.push({ layer: layer.id, depth: terrain._fboDepthTexture });
  const map = {
    painter: { renderLayer: render, context: { gl } },
    terrain,
    style: { tileManagers: { ours: { getTileByID: () => ({ tileID }) }, theirs: { getTileByID: () => ({ tileID: other }) } } },
  };
  return { map: map as unknown as MaplibreMap, painter: map.painter, render, terrain, tileID, other, seen, gl };
}

describe("liftSymbols", () => {
  const source = "ours";
  it("gives the symbols of the source the height of their line, others that of the ground", () => {
    const { map, painter, terrain, tileID, other } = inner();
    expect(canLiftSymbols(map)).toBe(true);
    const undo = liftSymbols(map, { source, isBuried: () => false, heightAt: (x) => (x < 0.5 ? 100 + x : undefined) });
    painter.renderLayer(painter, {}, { id: "any", source: "theirs" } as never);
    expect(terrain.getElevation(tileID, 2048, 0)).toBe(100.25);
    expect(terrain.getElevation(tileID, 8000, 0)).toBe(7);
    expect(terrain.getElevation(other, 2048, 0)).toBe(7);
    undo();
    expect(terrain.getElevation(tileID, 2048, 0)).toBe(7);
  });

  it("shows only the buried layers through the ground", () => {
    const { map, painter, render, seen, gl } = inner();
    const undo = liftSymbols(map, { source, isBuried: (id) => id === "tunnel", heightAt: () => undefined });
    for (const layer of [
      { id: "tunnel", source },
      { id: "lift", source },
      { id: "tunnel", source: "theirs" },
    ])
      painter.renderLayer(painter, {}, layer as never);
    expect(seen.map(({ depth }) => depth === "ground")).toEqual([false, true, true]);
    undo();
    expect(painter.renderLayer).toBe(render);
    expect(gl.deleteTexture).toHaveBeenCalledTimes(1);
  });
});

describe("blendProjection", () => {
  const projected = (x: number, w: number) => ({ projectTileCoordinates: () => ({ point: { x, y: 2 * x }, signedDistanceFromCamera: w, isOccluded: false }) });
  class Transform {
    _mercatorTransform = projected(0, 1);
    _verticalPerspectiveTransform = projected(1, 3);
    constructor(public _globeness: number) {}
    projectTileCoordinates() {
      return (this._globeness > 0 ? this._verticalPerspectiveTransform : this._mercatorTransform).projectTileCoordinates();
    }
  }
  const undos: (() => void)[] = [];
  afterEach(() => undos.splice(0).forEach((undo) => undo()));

  it("projects as the shaders do while the globe turns flat", () => {
    const own = Transform.prototype.projectTileCoordinates;
    undos.push(blendProjection(new Transform(1))!, blendProjection(new Transform(1))!);
    const half = new Transform(0.5).projectTileCoordinates();
    // The clip coordinates are blended, before the division: (0 * 1 + 1 * 3) / (1 + 3).
    expect(half).toEqual({ point: { x: 0.75, y: 1.5 }, signedDistanceFromCamera: 2, isOccluded: false });
    expect(new Transform(1).projectTileCoordinates().point.x).toBe(1);
    expect(new Transform(0).projectTileCoordinates().point.x).toBe(0);
    undos.pop()!();
    expect(new Transform(0.5).projectTileCoordinates().point.x).toBe(0.75);
    undos.pop()!();
    expect(Transform.prototype.projectTileCoordinates).toBe(own);
  });

  it("leaves transforms alone that it does not know", () => {
    expect(blendProjection({})).toBeUndefined();
  });
});

describe("LineLabels", () => {
  function setup() {
    let layers: { id: string; [k: string]: unknown }[] = [{ id: "names" }, { id: "shields" }, { id: "peaks" }];
    const listeners = new Set<(e: unknown) => void>();
    const sources = new Map<string, { data: unknown; setData: (d: unknown) => void }>();
    const map = {
      ...inner().map,
      getLayersOrder: () => layers.map(({ id }) => id),
      getLayer: (id: string) => layers.find((l) => l.id === id),
      addLayer: (layer: never, before?: string) => void layers.splice(before ? layers.findIndex((l) => l.id === before) : layers.length, 0, layer),
      removeLayer: (id: string) => void (layers = layers.filter((l) => l.id !== id)),
      getSource: (id: string) => sources.get(id),
      addSource: (id: string, { data }: { data: unknown }) => {
        const added = { data, setData: (d: unknown) => void (added.data = d) };
        sources.set(id, added);
      },
      removeSource: (id: string) => void sources.delete(id),
      isSourceLoaded: () => true,
      on: (type: string, f: (e: unknown) => void) => void (type === "sourcedata" && listeners.add(f)),
      off: (_: string, f: (e: unknown) => void) => void listeners.delete(f),
    } as unknown as MaplibreMap;
    const style = [
      {
        id: "names",
        type: "symbol",
        source: "mtk",
        "source-layer": "road_label",
        layout: { "symbol-placement": "line", "symbol-spacing": 500, "text-field": ["get", "name"] },
      },
      {
        id: "shields",
        type: "symbol",
        source: "mtk",
        "source-layer": "road_label",
        layout: { "symbol-placement": "line", "text-field": "A1", "text-rotation-alignment": "viewport" },
      },
    ] as SymbolLayerSpecification[];
    const layersOf = ({ properties }: { properties: Record<string, unknown> }) => (properties.ref ? ["shields"] : ["names"]);
    return {
      labels: new LineLabels(
        map,
        "scene3d-",
        () => style,
        layersOf,
        () => 1,
      ),
      order: () => layers.map(({ id }) => id),
      layers: () => layers,
      sources,
      loaded: () => [...listeners].forEach((f) => f({ sourceId: "scene3d-line_labels", sourceDataType: "content" })),
    };
  }
  const of = (sort: string, properties: object) =>
    line([[0, 0, 5]], { ...properties, [NAME_SORT]: sort, [NAME_LAYER]: "road_label", [NAME_FROM]: 1, [NAME_TO]: 9, [LABEL_KIND]: "name", [LABEL_HEIGHT]: 5 });

  it("copies the layers that draw any of them, each right above its own, and takes them back", () => {
    const { labels, order, layers, sources, loaded } = setup();
    labels.set(labelsOf());
    expect(sources.size).toBe(0);
    labels.set(labelsOf(of("tunnels", { name: "T" })));
    expect(order()).toEqual(["names", "scene3d-line_labels:tunnels:names", "shields", "peaks"]);
    loaded();
    labels.set(labelsOf(of("bridges", { ref: "A1" }), of("tunnels", { ref: "A1" })));
    expect(order()).toHaveLength(6);
    expect(labels.intact).toBe(true);
    const copy = layers()[1] as unknown as { layout: Record<string, unknown>; filter: unknown[] };
    expect(copy.layout).toMatchObject({ "symbol-placement": "line-center", "symbol-height-anchor": "absolute", "symbol-height-offset": ["get", LABEL_HEIGHT] });
    expect(copy.layout).not.toHaveProperty("symbol-spacing");
    expect(copy).not.toHaveProperty("source-layer");
    labels.remove();
    labels.stop();
    expect(order()).toEqual(["names", "shields", "peaks"]);
    expect(sources.size).toBe(0);
  });

  it("shows the symbols on their way before it takes those that have come since", () => {
    const { labels, sources, loaded } = setup();
    const data = () => (sources.get("scene3d-line_labels") as { data: { features: { properties: { name: string } }[] } }).data.features[0].properties.name;
    for (const name of ["A", "B", "C"]) labels.set(labelsOf(of("tunnels", { name })));
    expect(data()).toBe("A");
    expect(labels.isIdle).toBe(false);
    loaded();
    expect(data()).toBe("C");
    expect(labels.isIdle).toBe(false);
    loaded();
    expect(labels.isIdle).toBe(true);
  });
});
