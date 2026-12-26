import { closest } from "../bridges/network";
import type { Ground, Point } from "../bridges/types";
import { MeshLayer, type Scope, type TileOptions } from "../MeshLayer";
import { looksAlong, sidesOf } from "../styleLines";
import { buildLifts, type Lift } from "./lifts";
import { buildLiftMesh, LIFT_PARTS } from "./mesh";
import { LIFT_COLORS, liftFilter, type LiftKind, type LiftPart, type LiftPiece } from "./types";

/** Lifts remembered at most. */
const KNOWN_MAX = 300;
/** A line this close (m) to a remembered lift is a part of it. */
const SAME_M = 3;

/** From this zoom of the map on the ropes are drawn as thick as they are built, below it thicker, or they would vanish. */
const FULL_ZOOM = 17;

export interface LiftLayerOptions extends TileOptions {
  id: string;
  kinds: readonly LiftKind[];
  colors?: Partial<Record<LiftPart, string>>;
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

  protected keyOf({ kind }: LiftPiece) {
    return `${kind}${this.grow}`;
  }

  protected pieces(scope: Scope): LiftPiece[] {
    // In steps, so that not every little move of the map builds anew.
    this.grow = Math.max(1, 2 ** (FULL_ZOOM - Math.round(scope.map.getZoom() * 2) / 2));
    const cut = this.cutter(scope);
    return this.query(scope, liftFilter(this.options.kinds, this.options.tileZoom)).flatMap((feature) =>
      cut(feature).map((piece) => ({ ...piece, ...this.lookOf(feature), kind: String(feature.properties?.subtype) as LiftKind })),
    );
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
      const whole = lifts.filter((lift) => lift.whole);
      const isSame = (a: Lift, b: Lift) => {
        const [p, q] = [b.supports[0], b.supports[b.supports.length - 1]];
        return a.kind === b.kind && isOn(a, [p.x, p.y]) && isOn(a, [q.x, q.y]);
      };
      const others = this.known.filter((_, i) => !whole.some((lift) => isSame(known[i], lift)));
      this.known = [...others, ...whole.map((lift) => moved(lift, toMercator))].slice(-KNOWN_MAX);
    }
    const all = [...lifts, ...[...shown].map((i) => known[i])];
    if (this.options.models !== false) return buildLiftMesh(all, this.grow);
    const looks = looksAlong(pieces);
    this.ribbons = all.map(({ kind, supports }) => {
      const sides = sidesOf(supports);
      const points = supports.map(({ x, y, at, ground, height }, i) => ({ x, y, at, side: sides[i], base: ground, offset: height }));
      return { points, looks: looks(kind, supports), facing: true };
    });
    return new Float32Array(0);
  }
}
