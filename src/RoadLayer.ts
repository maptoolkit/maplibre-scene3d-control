import type { FilterSpecification } from "maplibre-gl";
import { MeshLayer, type Cutter, type Piece, type Scope, type TileFeature } from "./MeshLayer";
import { SIGHT } from "./bridges/approaches";
import { cutter, type GroundCut } from "./groundLines";
import { RAMP_WIDTH, ROAD_WIDTHS, type BridgeKind, type Point, type Road } from "./bridges/types";

/** Size of a cell of the decks' memory in mercator units (10 m at the equator) and how many cells it holds at most. */
const MEMORY_CELL = 2.5e-7;
const MEMORY_MAX = 50000;
/** The cell itself first, then those around it. */
const NEIGHBOURS = [
  [0, 0],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

/** What of the roads is neither bridge nor tunnel. */
const ON_GROUND = [
  "all",
  ["!", ["in", ["get", "crossing"], ["literal", ["bridge", "tunnel"]]]],
  ["in", ["get", "type"], ["literal", [...Object.keys(ROAD_WIDTHS), "path"]]],
] as never;

/** Which ways on the ground the layers draw instead of the style, and what the ground keeps of them. */
export class Takeover {
  /** By layer, in mercator. */
  private readonly taken = new Map<string, Point[][]>();
  private ids: (number | string)[] = [];
  private key = "";
  private last = "";

  constructor(private readonly onGround: (cut: GroundCut) => void) {}

  /** `taken` after a build; without one, only other tiles may have loaded. */
  settle(layer: string, taken: Point[][] | undefined, scope: Scope, cut: Cutter, query: (filter: FilterSpecification, anyZoom?: boolean) => TileFeature[]) {
    if (taken) this.taken.set(layer, taken);
    const all = [...this.taken.values()].flat();
    if (!all.length && !this.key) return;
    const without = cutter(all.map((line) => line.map(scope.fromMercator)));
    // Not from coarse terrain while tiles still load: every change makes MapLibre draw the ground anew.
    if (taken && scope.loaded) {
      const found = all.length ? query(ON_GROUND).filter((f) => f.id !== undefined && cut(f).some(({ points }) => without(points).cut)) : [];
      this.ids = [...new Set(found.map(({ id }) => id!))];
    }
    const { ids } = this;
    // All they have in any tile, also in the coarser ones far away: a feature is hidden wherever it is.
    const features = ids.length ? query(["in", ["id"], ["literal", ids]] as never, true) : [];
    const key = features.map(({ id, tile }) => `${id}@${tile?.z}/${tile?.x}/${tile?.y}`).join();
    if (!taken && key === this.key) return;
    this.key = key;
    const next: GroundCut = {
      ids,
      properties: features.map(({ properties }) => ({ ...properties })),
      features: features.flatMap((feature) => {
        const rest = cut(feature).flatMap(({ points }) => without(points).rest);
        const coordinates = rest.map((line) => line.map((p) => scope.toLngLat(p).toArray()));
        // A plain object: the properties MapLibre hands out have no prototype, and its worker takes only those with one.
        return coordinates.length
          ? [{ type: "Feature" as const, properties: { ...feature.properties }, geometry: { type: "MultiLineString" as const, coordinates } }]
          : [];
      }),
    };
    const json = JSON.stringify(next);
    if (json === this.last) return;
    this.last = json;
    this.onGround(next);
  }
}

/** What bridges and tunnels share: the roads on the ground around them, and heights that hold when an end goes out of view. */
export abstract class RoadLayer<Part extends string, P extends Piece> extends MeshLayer<Part, P> {
  /** Heights seen so far, by kind and place. */
  private readonly heights = new Map<string, number>();

  protected forget() {
    this.heights.clear();
  }

  /** The way that goes on at an end may be in the next tile. */
  protected readonly reach: number = SIGHT;

  private place({ toMercator }: Scope, x: number, y: number) {
    return toMercator([x, y]).map((v) => Math.floor(v / MEMORY_CELL));
  }

  /** The height remembered for a kind at a point. */
  protected recall(scope: Scope) {
    return (kind: BridgeKind, x: number, y: number) => {
      const [cx, cy] = this.place(scope, x, y);
      for (const [i, j] of NEIGHBOURS) {
        const h = this.heights.get(`${kind}${cx + i},${cy + j}`);
        if (h !== undefined) return h;
      }
      return undefined;
    };
  }

  /** Those whose ends are all in view keep their height when the map moves on. */
  protected remember(scope: Scope, all: { kind: BridgeKind; settled: boolean; stations: { x: number; y: number; base: number }[] }[]) {
    if (this.heights.size > MEMORY_MAX) this.heights.clear();
    // Not from coarse terrain or half of an interchange while tiles still load.
    if (scope.loaded)
      for (const { kind, settled, stations } of all) if (settled) for (const s of stations) this.heights.set(`${kind}${this.place(scope, s.x, s.y)}`, s.base);
  }

  /** Where the ways on the ground are drawn by this layer instead, in mercator; set by the build. */
  protected taken: Point[][] = [];
  /** Shared by the layers of the same roads: a way may lead from a bridge into a tunnel. */
  protected readonly takeover?: Takeover;

  protected settle(scope: Scope, built: boolean) {
    this.takeover?.settle(this.id, built ? this.taken : undefined, scope, this.cutter(scope), (filter, anyZoom) =>
      this.query(scope, filter, undefined, anyZoom),
    );
  }

  /** What runs on the ground: piers keep off it, and the bridges go over into it. */
  protected ways(scope: Scope): Road[] {
    const cut = this.cutter(scope);
    return this.query(scope, ON_GROUND).flatMap((feature) => {
      const { properties } = feature;
      const type = String(properties?.type);
      const width = type === "path" ? 0 : properties?.ramp === 1 ? RAMP_WIDTH : ROAD_WIDTHS[type];
      const family = type === "path" ? "path" : type === "railway" ? "track" : "road";
      const look = this.lookOf(feature);
      return cut(feature).map(({ points }): Road => ({ points, width, family, look }));
    });
  }
}
