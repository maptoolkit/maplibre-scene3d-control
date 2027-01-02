import { closest } from "../bridges/network";
import type { Ground, Point } from "../bridges/types";
import { MeshLayer, TERRAIN_CELLS, type Scope, type TileOptions } from "../MeshLayer";
import { EDGE_UNITS, EXTENT } from "../tunnels/coarse";
import { looksAlong, sidesOf, type Ribbon } from "../styleLines";
import { buildLifts, type Lift } from "./lifts";
import { buildLiftMesh, LIFT_PARTS } from "./mesh";
import { LIFT_COLORS, LIFT_PROFILES, liftFilter, type LiftKind, type LiftPart, type LiftPiece } from "./types";

/** Lifts remembered at most. */
const KNOWN_MAX = 300;
/** A line this close (m) to a remembered lift is a part of it. */
const SAME_M = 3;

/** The ropes from afar may be so many cells of the drawn terrain behind it and still show: it is coarser than what they are built over. */
const THROUGH_CELLS = 1.5;
/** So many times as far as the points of a tile are off. */
const CELL_COARSE = EXTENT / EDGE_UNITS / TERRAIN_CELLS;

/** From this zoom of the map on the ropes are drawn as thick as they are built, below it thicker, or they would vanish. */
const FULL_ZOOM = 17;

/** The names along a rope take it as so many straight parts between two pylons. */
const ROPE_PARTS = 6;

export interface LiftLayerOptions extends TileOptions {
  id: string;
  kinds: readonly LiftKind[];
  colors?: Partial<Record<LiftPart, string>>;
}

/** The ropes of a lift as the line the style draws. */
function ribbonOf({ kind, supports, coarse = 0 }: Lift, looks: ReturnType<typeof looksAlong>): Ribbon {
  const sides = sidesOf(supports);
  const points = supports.map(({ x, y, at, ground, height }, i) => ({ x, y, at, side: sides[i], base: ground, offset: height }));
  return { points, looks: looks(kind, supports), facing: true, farther: -THROUGH_CELLS * coarse * CELL_COARSE };
}

/** Draws the aerial lifts of a vector source as ropes on generic pylons over the map's terrain. */
export class LiftLayer extends MeshLayer<LiftPart, LiftPiece> {
  /** The lifts seen whole so far, in mercator: where the map shows only a part of one, its pylons stay where they were. */
  private known: Lift[] = [];

  /** How much thicker than built ropes are drawn at the map's zoom. */
  private grow = 1;

  constructor(private readonly options: LiftLayerOptions) {
    super(options.id, options, { parts: LIFT_PARTS, defaults: LIFT_COLORS, colors: options.colors });
  }

  protected forget() {
    this.known = [];
  }

  protected keyOf({ kind, coarse }: LiftPiece) {
    return `${kind}${coarse === undefined ? this.grow : ""}`;
  }

  protected pieces(scope: Scope): LiftPiece[] {
    // In steps, so that not every little move of the map builds anew.
    this.grow = Math.max(1, 2 ** (FULL_ZOOM - Math.round(scope.map.getZoom() * 2) / 2));
    const { kinds, tileZoom } = this.options;
    const wanted = liftFilter(kinds);
    const cut = this.cutter(scope, wanted);
    return this.query(scope, wanted, undefined, true).flatMap((feature) => {
      const look = this.lookOf(feature);
      const coarse = look.tileZoom < tileZoom ? { coarse: (EDGE_UNITS * this.tileM(scope, look.tileZoom)) / EXTENT } : {};
      return cut(feature).map((piece) => ({ ...piece, ...look, ...coarse, kind: String(feature.properties?.subtype) as LiftKind }));
    });
  }

  protected build(pieces: LiftPiece[], ground: Ground, scope: Scope): Float32Array {
    const { loaded, toMercator, fromMercator } = scope;
    const moved = (lift: Lift, to: (p: Point) => Point): Lift => ({
      ...lift,
      supports: lift.supports.map((s) => {
        const [x, y] = to([s.x, s.y]);
        return { ...s, x, y };
      }),
    });
    const known = this.known.map((lift) => moved(lift, fromMercator));
    const isOn = (lift: Lift, p: Point) =>
      lift.supports.some((s, i) => i > 0 && closest(p, [lift.supports[i - 1].x, lift.supports[i - 1].y], [s.x, s.y]).d < SAME_M);
    const shown = new Set<number>();
    const lifts = buildLifts(pieces, ground, this.water(scope), (kind, line) => {
      const i = known.findIndex((lift) => lift.kind === kind && isOn(lift, line[0]) && isOn(lift, line[line.length - 1]));
      if (i >= 0) shown.add(i);
      return i >= 0;
    });
    if (loaded) {
      const whole = lifts.filter((lift) => lift.whole && lift.coarse === undefined);
      const isSame = (a: Lift, b: Lift) => {
        const [p, q] = [b.supports[0], b.supports[b.supports.length - 1]];
        return a.kind === b.kind && isOn(a, [p.x, p.y]) && isOn(a, [q.x, q.y]);
      };
      const others = this.known.filter((_, i) => !whole.some((lift) => isSame(known[i], lift)));
      this.known = [...others, ...whole.map((lift) => moved(lift, toMercator))].slice(-KNOWN_MAX);
    }
    const all = [...lifts, ...[...shown].map((i) => known[i])];
    const near = this.options.models === false ? [] : all.filter(({ coarse }) => coarse === undefined);
    const looks = looksAlong(pieces);
    this.ribbons = all.filter((lift) => !near.includes(lift)).map((lift) => ribbonOf(lift, looks));
    this.naming = {
      sort: "lifts",
      courses: all.map((lift) => ({ type: "aerialway", zoom: this.zoomOf(lift, scope), points: this.ropeOf(lift, scope) })),
      roads: [],
    };
    return buildLiftMesh(near, this.grow);
  }

  /** As from afar: the ropes alone. */
  protected first(pieces: LiftPiece[], ground: Ground, scope: Scope): Ribbon[] {
    const looks = looksAlong(pieces);
    return buildLifts(pieces, ground, this.water(scope)).map((lift) => ribbonOf(lift, looks));
  }

  /** The zoom of the tiles a lift is from, by how far their points are off. */
  private zoomOf({ coarse }: Lift, scope: Scope) {
    return coarse === undefined ? this.options.tileZoom : Math.round(Math.log2((EDGE_UNITS * this.tileM(scope, 0)) / EXTENT / coarse));
  }

  /** The course of the ropes, as high as they are drawn. */
  private ropeOf({ kind, supports, coarse }: Lift, scope: Scope) {
    const exaggeration = scope.map.getTerrain()?.exaggeration ?? 1;
    const { sag } = LIFT_PROFILES[kind];
    return supports.flatMap((b, i) => {
      if (!i) return [{ x: b.x, y: b.y, height: b.ground * exaggeration + b.height }];
      const a = supports[i - 1];
      // From afar they are drawn straight.
      const n = coarse === undefined ? ROPE_PARTS : 1;
      return Array.from({ length: n }, (_, k) => {
        const t = (k + 1) / n;
        const mix = (from: number, to: number) => from + (to - from) * t;
        const hangs = coarse === undefined ? 4 * sag * (b.at - a.at) * t * (1 - t) : 0;
        return { x: mix(a.x, b.x), y: mix(a.y, b.y), height: mix(a.ground, b.ground) * exaggeration + mix(a.height, b.height) - hangs };
      });
    });
  }
}
