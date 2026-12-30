import { describe, expect, it } from "vitest";
import { LngLat, type Map as MaplibreMap } from "maplibre-gl";
import type { Point } from "../src/bridges/types";
import type { GroundCut } from "../src/groundLines";
import { LABEL_HEIGHT, LABEL_KIND, type DeckLabels } from "../src/bridges/labels";
import type { Scope, TileFeature } from "../src/MeshLayer";
import { finish } from "../src/mesh";
import { NAME_FROM, NAME_LAYER, NAME_SORT, NAME_TO, Names, sparse, type NameCourse, type NameTiles } from "../src/names";

const PER_DEGREE = 111_195;
/** A map at 0/0, where mercator and degrees are as good as the same: local metres, x to the east and y to the south. */
const scope = {
  map: { getCenter: () => new LngLat(0, 0) } as unknown as MaplibreMap,
  loaded: true,
  flat: false,
  toLngLat: ([x, y]: Point) => new LngLat(x / PER_DEGREE, -y / PER_DEGREE),
  toLocal: ([lng, lat]: number[]): Point => [lng * PER_DEGREE, -lat * PER_DEGREE],
  toMercator: (p: Point) => p,
  fromMercator: (p: Point) => p,
} as Scope;

interface Line {
  id?: number;
  points: Point[];
  properties: Record<string, unknown>;
  z?: number;
}
const featureOf = ({ id, points, properties, z = 15 }: Line) => ({ id, properties, tile: { z, x: 0, y: 0 }, points }) as unknown as TileFeature;

function run(lines: Line[], courses: NameCourse[], sort: "tunnels" | "bridges" | "lifts" = "tunnels") {
  const features = lines.map(featureOf);
  const tiles = (now = features): NameTiles => ({
    sourceLayer: "road",
    query: (filter) => {
      const ids = JSON.stringify(filter).startsWith('["in",["id"]') ? (filter as unknown as [string, unknown, [string, unknown[]]])[2][1] : undefined;
      return ids ? now.filter(({ id }) => ids.includes(id)) : now;
    },
    cut: (feature) => [{ points: (feature as unknown as Line).points }] as never,
    tileM: (zoom) => 40_075_016 / 2 ** zoom,
  });
  let labels: DeckLabels["features"] = [];
  let cut: GroundCut | undefined;
  let told = 0;
  const names = new Names("road_label", (e) => {
    told++;
    labels = e.labels?.features ?? labels;
    cut = e.cut ?? cut;
  });
  const build = (all = courses) => {
    finish(names.build("t", sort, all, [], scope, tiles()));
    names.settle(true, scope, tiles());
  };
  build();
  const of = (kind: string, zoom: number) =>
    labels.filter(({ properties: p }) => p[LABEL_KIND] === kind && (p[NAME_FROM] as number) <= zoom && zoom < (p[NAME_TO] as number));
  const left = () =>
    (cut?.features ?? []).flatMap(({ geometry }) => geometry.coordinates).map((line) => line.map((p) => scope.toLocal(p).map((v) => Math.round(v) + 0)));
  return { names, build, of, left, tiles, labels: () => labels, cut: () => cut, told: () => told };
}

/** A tunnel from x = 0 to 2000 that rises from 100 to 300 m. */
const tunnel: NameCourse = {
  type: "motorway",
  zoom: 14,
  points: [
    { x: 0, y: 0, height: 100 },
    { x: 2000, y: 0, height: 300 },
  ],
};
const road = (id: number, y: number, properties: object = {}): Line => ({
  id,
  points: [
    [-1000, y],
    [3000, y],
  ],
  properties: { type: "motorway", name: "Long Tunnel", ref: "A1", ...properties },
});

describe("Names", () => {
  it("go with the line, at its height, and the ground keeps what is beyond it", () => {
    const { of, left, cut } = run([road(1, 0)], [tunnel]);
    expect(cut()!.ids).toEqual([1]);
    expect(left()).toEqual([
      [
        [-1000, 0],
        [0, 0],
      ],
      [
        [2000, 0],
        [3000, 0],
      ],
    ]);
    for (const kind of ["name", "icon"]) {
      const all = of(kind, 15);
      expect(all.length).toBeGreaterThan(0);
      for (const { properties, geometry } of all) {
        expect(properties).toMatchObject({ name: "Long Tunnel", ref: "A1", [NAME_SORT]: "tunnels", [NAME_LAYER]: "road_label" });
        for (const [lng, , height] of geometry.coordinates as number[][]) {
          const [x] = scope.toLocal([lng, 0]);
          expect(x).toBeGreaterThan(-1);
          expect(x).toBeLessThan(2001);
          expect(height).toBeCloseTo(100 + x / 10, 0);
        }
        // A straight one: its ends say it all.
        const [first, last] = geometry.coordinates as number[][];
        expect(geometry.coordinates).toHaveLength(2);
        expect(properties[LABEL_HEIGHT]).toBeCloseTo((first[2] + last[2]) / 2, 0);
      }
    }
  });

  it("have at every zoom from one on places of their own", () => {
    const { of } = run([road(1, 0)], [tunnel]);
    expect(of("name", 8)).toHaveLength(0);
    expect(of("icon", 13).length).toBeGreaterThan(0);
    expect(of("name", 18).length).toBeGreaterThan(of("name", 15).length);
    expect(of("name", 22)).toHaveLength(of("name", 18).length);
  });

  it("of other roads stay on the ground: beside the tunnel, across it, of another type", () => {
    const across: Line = {
      id: 3,
      points: [
        [1000, -500],
        [1000, 500],
      ],
      properties: { type: "motorway", name: "Across" },
    };
    const { labels, cut } = run([road(2, 20), across, road(4, 0, { type: "minor", name: "Above" })], [tunnel]);
    expect(labels()).toEqual([]);
    expect(cut()).toBeUndefined();
  });

  it("of routes, which have no type, go with every road", () => {
    const { labels, cut } = run([road(5, 0, { type: undefined, name: undefined, ref: "E1" })], [tunnel]);
    expect(cut()!.ids).toEqual([5]);
    expect(new Set(labels().map(({ properties }) => properties[LABEL_KIND]))).toEqual(new Set(["icon"]));
  });

  it("are simplified more than the roads in coarse tiles", () => {
    const at = (z: number) => run([{ ...road(1, 25), z }], [{ ...tunnel, zoom: z }]).labels().length;
    expect(at(12)).toBeGreaterThan(0);
    expect(at(14)).toBe(0);
  });

  it("go by how far a short tunnel is from the ground: at once, from zoom 15 on or not at all", () => {
    const short = (apart: number): NameCourse => ({ ...tunnel, apart, points: [tunnel.points[0], { x: 60, y: 0, height: 100 }] });
    const zooms = (cut?: GroundCut) => cut?.features.map(({ properties: p, geometry }) => [p[NAME_FROM], p[NAME_TO], geometry.coordinates.length]);
    expect(zooms(run([road(1, 0)], [short(30)]).cut())).toEqual([[undefined, undefined, 2]]);
    const { cut, labels } = run([road(1, 0)], [short(8)]);
    expect(zooms(cut())).toEqual([
      [undefined, 15, 1],
      [15, undefined, 2],
    ]);
    expect(labels().length).toBeGreaterThan(0);
    for (const { properties } of labels()) expect(properties[NAME_FROM]).toBeGreaterThanOrEqual(15);
    expect(run([road(1, 0)], [short(1)]).labels()).toEqual([]);
    expect(run([road(1, 0)], [{ ...short(8), zoom: 12 }]).labels()).toEqual([]);
  });

  it("stay on the ground over ground that is not known yet, and without an id to hide them by", () => {
    const unknown = { ...tunnel, points: tunnel.points.map((p) => ({ ...p, height: -1e4 })) };
    expect(run([road(1, 0)], [unknown]).labels()).toEqual([]);
    expect(run([{ ...road(1, 0), id: undefined }], [tunnel]).labels()).toEqual([]);
  });

  it("come back to the ground with the tunnel gone, and say nothing twice", () => {
    const { names, build, labels, left, tiles, told } = run([road(1, 0)], [tunnel]);
    const once = told();
    build();
    names.settle(false, scope, tiles());
    expect(told()).toBe(once);
    build([]);
    expect(labels()).toEqual([]);
    expect(left()).toEqual([
      [
        [-1000, 0],
        [3000, 0],
      ],
    ]);
  });

  it("have lines with no more points than it takes, also up and down", () => {
    const wave = Array.from({ length: 101 }, (_, i) => ({ x: i * 5, y: i < 50 ? 0 : (i - 50) * 5, height: 100 + 5 * Math.sin(i / 10) }));
    const few = sparse(wave);
    expect(few.length).toBeLessThan(40);
    expect([few[0], few[few.length - 1]]).toEqual([wave[0], wave[100]]);
    for (const p of wave) {
      const n = Math.max(
        1,
        few.findIndex((q) => q.x >= p.x),
      );
      const [a, b] = [few[n - 1], few[n]];
      const t = (p.x - a.x) / (b.x - a.x);
      expect(Math.abs(a.y + (b.y - a.y) * t - p.y)).toBeLessThan(0.3);
      expect(Math.abs(a.height + (b.height - a.height) * t - p.height)).toBeLessThan(0.3);
    }
  });
});
