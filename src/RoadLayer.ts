import { MeshLayer, type Piece, type Scope } from "./MeshLayer";
import { SIGHT } from "./bridges/approaches";
import { RAMP_WIDTH, ROAD_WIDTHS, type BridgeKind, type Road } from "./bridges/types";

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

  /** What runs on the ground: piers keep off it, and the bridges go over into it. */
  protected ways(scope: Scope): Road[] {
    const filter = [
      "all",
      ["!", ["in", ["get", "crossing"], ["literal", ["bridge", "tunnel"]]]],
      ["in", ["get", "type"], ["literal", [...Object.keys(ROAD_WIDTHS), "path"]]],
    ] as never;
    const cut = this.cutter(scope);
    return this.query(scope, filter).flatMap((feature) => {
      const { properties } = feature;
      const type = String(properties?.type);
      const width = type === "path" ? 0 : properties?.ramp === 1 ? RAMP_WIDTH : ROAD_WIDTHS[type];
      const family = type === "path" ? "path" : type === "railway" ? "track" : "road";
      return cut(feature).map(({ points }): Road => ({ points, width, family }));
    });
  }
}
