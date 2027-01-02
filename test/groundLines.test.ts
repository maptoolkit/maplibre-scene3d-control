import { describe, expect, it } from "vitest";
import type { LineLayerSpecification, Map as MaplibreMap } from "maplibre-gl";
import type { Point } from "../src/bridges/types";
import { buildBridges } from "../src/bridges/network";
import { cutter, GroundLines, NO_CUT, overhangs, unlessCut, type GroundCut } from "../src/groundLines";
import { StyleLines } from "../src/styleLines";

describe("cutter", () => {
  const cut = cutter([
    [
      [100, 0],
      [130, 0],
      [160, 0],
    ],
  ]);

  it("leaves what is beyond the span, on both sides of it", () => {
    const { rest, cut: isCut } = cut([
      [0, 0],
      [120, 0.3],
      [300, 0],
    ]);
    expect(isCut).toBe(true);
    expect(rest).toHaveLength(2);
    expect(rest[0][0]).toEqual([0, 0]);
    expect(rest[0][rest[0].length - 1][0]).toBeCloseTo(100, 0);
    expect(rest[1][0][0]).toBeCloseTo(160, 0);
    expect(rest[1][rest[1].length - 1]).toEqual([300, 0]);
  });

  it("leaves nothing of a line that is all under the deck, and no scraps", () => {
    const line: Point[] = [
      [99, 0],
      [161, 0],
    ];
    expect(cut(line)).toEqual({ rest: [], cut: true });
  });

  it("does not touch lines beside the span or across it", () => {
    for (const line of [
      [
        [0, 4],
        [300, 4],
      ],
      [
        [130, -50],
        [130, 50],
      ],
    ] as Point[][])
      expect(cut(line)).toEqual({ rest: [line], cut: false });
  });
});

describe("overhangs", () => {
  /** A cutting under the bridge from 0 to 40 whose edge the terrain has rounded off over `edge` metres. */
  const cutting = (edge: number) => (x: number) => (x < -edge || x > 40 + edge ? 10 : 4);
  const way = (from: number, to: number) => ({
    points: [
      [from, 0],
      [to, 0],
    ] as Point[],
    width: 5,
    family: "track" as const,
  });
  const build = (ground: (x: number) => number) =>
    buildBridges(
      [
        {
          points: [
            [0, 0],
            [40, 0],
          ],
          kind: "railway",
        },
      ],
      ground,
      undefined,
      [way(-200, 0), way(40, 200)],
    );

  it("are the approaches whose deck leaves the ground", () => {
    const spans = overhangs(build(cutting(6)), 1);
    expect(spans).toHaveLength(2);
    const xs = spans[0].map(([x]) => x);
    expect(Math.min(...xs)).toBeLessThan(-6);
    expect(Math.max(...xs)).toBeLessThanOrEqual(0.5);
  });

  it("are none where the ground is level up to the bridge", () => {
    expect(overhangs(build(cutting(-2)), 1)).toEqual([]);
  });
});

describe("unlessCut", () => {
  const cut = (v: unknown) => ["case", ["boolean", ["feature-state", "scene3d_cut"], false], 0, v];

  it("keeps the zoom in the outermost expression", () => {
    expect(unlessCut(undefined)).toEqual(cut(1));
    expect(unlessCut(0.5)).toEqual(cut(0.5));
    expect(unlessCut(["get", "opacity"])).toEqual(cut(["get", "opacity"]));
    expect(unlessCut(["interpolate", ["linear"], ["zoom"], 15, 0, 17, 0.3])).toEqual(["interpolate", ["linear"], ["zoom"], 15, cut(0), 17, cut(0.3)]);
    expect(unlessCut(["step", ["zoom"], 0, 14, ["get", "a"]])).toEqual(["step", ["zoom"], cut(0), 14, cut(["get", "a"])]);
  });

  it("does not know what to do with a function of the old kind", () => {
    expect(unlessCut({ stops: [[1, 0]] })).toBeUndefined();
  });
});

describe("GroundLines", () => {
  const style = (): LineLayerSpecification[] => [
    { id: "rail", type: "line", source: "mtk", "source-layer": "road", filter: ["==", ["get", "type"], "railway"], paint: { "line-opacity": 0.5 } },
    { id: "street", type: "line", source: "mtk", "source-layer": "road", filter: ["==", ["get", "type"], "minor"] },
  ];
  const cut = (id: number): GroundCut => ({
    ids: [id],
    properties: [{ type: "railway" }],
    features: [
      {
        type: "Feature",
        properties: { type: "railway" },
        geometry: {
          type: "MultiLineString",
          coordinates: [
            [
              [0, 0],
              [1, 0],
            ],
          ],
        },
      },
    ],
  });
  function setup() {
    let layers: { id: string; paint?: Record<string, unknown>; [k: string]: unknown }[] = style() as never;
    const sources = new Map<string, { data?: unknown; setData?: (d: unknown) => void }>([["mtk", {}]]);
    const listeners = new Set<(e: unknown) => void>();
    const hidden = new Set<unknown>();
    let redrawn = 0;
    const map = {
      getLayersOrder: () => layers.map(({ id }) => id),
      getLayer: (id: string) => layers.find((l) => l.id === id),
      addLayer: (layer: never, before?: string) => void layers.splice(before ? layers.findIndex((l) => l.id === before) : layers.length, 0, layer),
      removeLayer: (id: string) => void (layers = layers.filter((l) => l.id !== id)),
      getPaintProperty: (id: string, k: string) => layers.find((l) => l.id === id)?.paint?.[k],
      setPaintProperty: (id: string, k: string, v: unknown) => {
        const layer = layers.find((l) => l.id === id)!;
        layer.paint = { ...layer.paint, [k]: v };
      },
      getSource: (id: string) => sources.get(id),
      addSource: (id: string) => {
        const source = { data: undefined as unknown, setData: (d: unknown) => void (source.data = d) };
        sources.set(id, source);
      },
      removeSource: (id: string) => void sources.delete(id),
      isSourceLoaded: () => true,
      setFeatureState: ({ source, id }: { source: string; id: unknown }) => (source === "mtk" ? void hidden.add(id) : void redrawn++),
      removeFeatureState: ({ id }: { id: unknown }) => void hidden.delete(id),
      on: (type: string, f: (e: unknown) => void) => void (type === "sourcedata" && listeners.add(f)),
      off: (_: string, f: (e: unknown) => void) => void listeners.delete(f),
    };
    const lines = new StyleLines(style());
    const ground = new GroundLines(map as unknown as MaplibreMap, "scene3d-", "mtk", "road", style, (look) => lines.layersOf(look));
    const fire = (e: object) => [...listeners].forEach((f) => f({ sourceId: "scene3d-ground_lines", ...e }));
    return { map, ground, hidden, fire, loaded: () => fire({ sourceDataType: "content" }), redrawn: () => redrawn };
  }

  it("does not take the old lines for the new ones", () => {
    const { ground, hidden, fire, loaded } = setup();
    ground.set(cut(7));
    fire({ sourceDataType: "metadata" });
    expect([...hidden]).toEqual([]);
    loaded();
    expect([...hidden]).toEqual([7]);
  });

  it("has the ground drawn anew once, when all of the new lines are there", () => {
    const { ground, loaded, redrawn } = setup();
    ground.set(cut(7));
    expect(ground.isWaiting("scene3d-ground_lines")).toBe(true);
    expect(ground.isWaiting("mtk")).toBe(false);
    expect(redrawn()).toBe(0);
    loaded();
    expect(ground.isWaiting("scene3d-ground_lines")).toBe(false);
    loaded();
    expect(redrawn()).toBe(1);
  });

  it("shows what is on its way before it takes what has come since", () => {
    const { ground, hidden, loaded } = setup();
    ground.set(cut(7));
    ground.set(cut(8));
    ground.set(cut(9));
    expect(ground.isIdle).toBe(false);
    loaded();
    expect([...hidden]).toEqual([7]);
    expect(ground.isIdle).toBe(false);
    loaded();
    expect([...hidden]).toEqual([9]);
    expect(ground.isIdle).toBe(true);
  });

  it("hides the features only once what is left of them is there", () => {
    const { map, ground, hidden, loaded } = setup();
    ground.set(NO_CUT);
    expect(map.getSource("scene3d-ground_lines")).toBeUndefined();
    ground.set(cut(7));
    expect(map.getSource("scene3d-ground_lines")!.data).toMatchObject({ features: [{ properties: { type: "railway" } }] });
    expect([...hidden]).toEqual([]);
    loaded();
    expect([...hidden]).toEqual([7]);
    ground.set(cut(8));
    expect([...hidden]).toEqual([7]);
    loaded();
    expect([...hidden]).toEqual([8]);
  });

  it("copies only the layers that draw them, each right above its own", () => {
    const { map, ground } = setup();
    ground.set(cut(7));
    expect(map.getLayersOrder()).toEqual(["rail", "scene3d-ground_lines:rail", "street"]);
    const copy = map.getLayer("scene3d-ground_lines:rail")!;
    expect(copy).toMatchObject({ source: "scene3d-ground_lines", paint: { "line-opacity": 0.5 } });
    expect(copy["source-layer"]).toBeUndefined();
    expect(map.getPaintProperty("rail", "line-opacity")).toEqual(unlessCut(0.5));
    expect(ground.ownOpacity("rail", unlessCut(0.5))).toBe(0.5);
    expect(map.getPaintProperty("street", "line-opacity")).toBeUndefined();
  });

  it("notices a new style and takes everything back", () => {
    const { map, ground, hidden, loaded } = setup();
    ground.set(cut(7));
    loaded();
    expect(ground.intact).toBe(true);
    map.removeLayer("scene3d-ground_lines:rail");
    expect(ground.intact).toBe(false);
    ground.remove();
    expect([...hidden]).toEqual([]);
    expect(map.getLayersOrder()).toEqual(["rail", "street"]);
    expect(map.getPaintProperty("rail", "line-opacity")).toBe(0.5);
    expect(map.getSource("scene3d-ground_lines")).toBeUndefined();
    ground.apply();
    expect(map.getLayer("scene3d-ground_lines:rail")).toBeDefined();
  });
});
