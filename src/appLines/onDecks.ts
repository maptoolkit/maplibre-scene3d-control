import { closest, closestWithin, distance, Grid } from "../bridges/network";
import type { Point } from "../bridges/types";
import { clipLine } from "../MeshLayer";

/** A point on a deck, its height in two parts as in `RibbonPoint`, and the terrain there. */
export interface DeckPoint {
  x: number;
  y: number;
  base: number;
  offset: number;
  ground: number;
}

/** A deck as it is on the map, or the road in a tunnel. */
export interface DeckCourse {
  points: DeckPoint[];
  /** Half its width (m). */
  half: number;
  /** Whether it carries tracks. */
  track: boolean;
  /** Whether it goes on beyond the start / the end in a tile that has not loaded. */
  open: [start: boolean, end: boolean];
  /** Whether it is a tunnel, below the ground. */
  buried?: boolean;
  /** The zoom of the tiles it is from, if they are so coarse that its course is not exact. */
  zoom?: number;
}

/** A stretch of a line on a deck. */
export interface LiftedPoint {
  x: number;
  y: number;
  /** Distance from the start of the line. */
  at: number;
  base: number;
  offset: number;
  ground: number;
}

export interface Placed {
  lifted: LiftedPoint[][];
  /** ... and what goes through tunnels. */
  buried: LiftedPoint[][];
  /** What stays on the ground: a number is that point of the line, the others are where it was cut. */
  rest: (number | Point)[][];
}

/** A recorded track is this far (m) off its way at times; a deck takes it from so far beyond its edge. */
const REACH_M = 10;
/** Where a deck goes over into the ground both have the same course: there the deck is this much (m) nearer. */
const TIE_M = 0.5;
/** Hardly anybody plans a route on tracks: a deck with tracks counts as this much (m) farther away. */
const TRACK_M = 5;
/** So does one that runs in another direction (cosine) than the line over this distance (m) to both sides. */
const ACROSS_M = 6;
const ALONG = 0.9;
const DIRECTION_M = 6;
/** Without a way on the ground nearby the line counts as this far (m) from one. */
const NO_WAY_M = 8;
/** Distance (m) between two points of a line that look for a deck. */
const STEP_M = 4;
/** What lies on a deck for less than this (m) only crosses it. */
const CROSSING_M = 5;
/** From one deck to the next one the height differs by no more than this (m), and by this much per metre. */
const JUMP_M = 1.5;
const JUMP_PER_M = 0.5;
/** Nobody gets onto a deck that is higher above the ground than this (m) but from another deck. */
const HANGS_M = 3;
/** To leap up there, or to a deck above, counts as much as being this far (m) off at one point; to start or end there half. */
const LEAP = 50;
/** Into a tunnel and out of it there is no way but its ends. */
const NEVER = 1e6;
/** This far (m) from an end in a tile that has not loaded, the way there may still come. */
const OPEN_M = 30;
/** The middle of a line stays this far (m) from the edge of the deck, over this distance (m) from where it gets onto it. */
const EDGE_M = 0.6;
const EASE_M = 15;
/**
 * A deck takes the line also where it is level with the ground, down to this depth (m): it covers what lies there. A
 * tunnel takes it only from this depth on.
 */
const JOINT_M = 0.3;
/** Where a line gets onto a deck is looked for in this many halves of a step. */
const HALVES = 8;
/** What is left of a line at its start or end and is shorter (m) is a scrap. */
const SCRAP_M = 0.5;
const CELL_M = 24;

interface Segment {
  a: DeckPoint;
  b: DeckPoint;
  deck: DeckCourse;
  /** Whether the deck starts / ends with it. */
  first: boolean;
  last: boolean;
  /** Whether that is near an end in a tile that has not loaded. */
  open: boolean;
}

interface Spot extends DeckPoint {
  deck: DeckCourse;
  /** Distance from the middle of the deck. */
  aside: number;
  /** ... with what else speaks against this deck. */
  cost: number;
  open: boolean;
}

interface Sample {
  p: Point;
  at: number;
  /** Which point of the line it is, if it is one. */
  index?: number;
  spot?: Spot;
}

export type Box = [x0: number, y0: number, x1: number, y1: number];
export function boxOf(points: Point[]): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: DeckPoint, b: DeckPoint, t: number): DeckPoint => ({
  x: mix(a.x, b.x, t),
  y: mix(a.y, b.y, t),
  base: mix(a.base, b.base, t),
  offset: mix(a.offset, b.offset, t),
  ground: mix(a.ground, b.ground, t),
});
const isAlong = (dir: Point, a: Point, b: Point) => {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  return Math.abs(dir[0] * dx + dir[1] * dy) >= ALONG * Math.hypot(dx, dy);
};
const smooth = (t: number) => t * t * (3 - 2 * t);

/** Lines on the ground, to ask how far away the nearest one is that runs in a direction. */
class Ways {
  private readonly segments = new Grid<{ a: Point; b: Point }>(CELL_M);

  /** Only what `isNear` a deck; the box is around all of that. */
  constructor(lines: Point[][], [x0, y0, x1, y1]: Box, isNear: (x: number, y: number) => boolean) {
    for (const line of lines)
      for (let i = 1; i < line.length; i++) {
        const [p, q] = [line[i - 1], line[i]];
        if (Math.max(p[0], q[0]) < x0 || Math.min(p[0], q[0]) > x1 || Math.max(p[1], q[1]) < y0 || Math.min(p[1], q[1]) > y1) continue;
        const n = Math.max(1, Math.ceil(distance(p, q) / CELL_M));
        const on = (k: number): Point => [mix(p[0], q[0], k / n), mix(p[1], q[1], k / n)];
        for (let k = 0; k < n; k++) {
          const [x, y] = [mix(p[0], q[0], (k + 0.5) / n), mix(p[1], q[1], (k + 0.5) / n)];
          if (isNear(x, y)) this.segments.add(x, y, { a: on(k), b: on(k + 1) });
        }
      }
  }

  /** ... if it is nearer than `most`, else that. */
  nearest(p: Point, dir: Point, most: number): number {
    let least = most;
    for (const { a, b } of this.segments.near(...p)) {
      const { d } = closest(p, a, b);
      if (d < least && isAlong(dir, a, b)) least = d;
    }
    return least;
  }
}

/** Finds the decks and tunnels that lines run along. All in metres around the same point. */
export class OnDecks {
  private readonly segments = new Grid<Segment>(CELL_M);
  /** Around all decks, with the reach. */
  readonly box: Box = [Infinity, Infinity, -Infinity, -Infinity];

  /** `ways`: what runs on the ground; only asked for when a line comes near a deck. */
  constructor(
    decks: DeckCourse[],
    private readonly ways: () => Point[][],
    private readonly exaggeration: number,
  ) {
    const { box } = this;
    for (const deck of decks) {
      const { points, half, open } = deck;
      const ats = [0];
      for (let i = 1; i < points.length; i++) ats.push(ats[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
      const length = ats[ats.length - 1];
      for (const { x, y } of points) {
        box[0] = Math.min(box[0], x - half - REACH_M);
        box[1] = Math.min(box[1], y - half - REACH_M);
        box[2] = Math.max(box[2], x + half + REACH_M);
        box[3] = Math.max(box[3], y + half + REACH_M);
      }
      for (let i = 1; i < points.length; i++) {
        const n = Math.max(1, Math.ceil((ats[i] - ats[i - 1]) / CELL_M));
        for (let k = 0; k < n; k++) {
          const [a, b] = [between(points[i - 1], points[i], k / n), between(points[i - 1], points[i], (k + 1) / n)];
          const [x, y] = [(a.x + b.x) / 2, (a.y + b.y) / 2];
          for (const dx of [-CELL_M, 0, CELL_M]) for (const dy of [-CELL_M, 0, CELL_M]) this.cells.add(this.cellOf(x + dx, y + dy));
          this.segments.add(x, y, {
            a,
            b,
            deck,
            first: i === 1 && k === 0,
            last: i === points.length - 1 && k === n - 1,
            open: (open[0] && ats[i - 1] < OPEN_M) || (open[1] && length - ats[i] < OPEN_M),
          });
        }
      }
    }
  }

  /** The cells around all segments: most of what is asked for is not near any, and one lookup tells. */
  private readonly cells = new Set<number>();
  private cellOf(x: number, y: number) {
    return Math.floor(x / CELL_M) * 0x4000000 + Math.floor(y / CELL_M);
  }
  private isNear(x: number, y: number) {
    return this.cells.has(this.cellOf(x, y));
  }

  private known?: Ways;
  private nearestWay(p: Point, dir: Point) {
    return (this.known ??= new Ways(this.ways(), this.box, (x, y) => this.isNear(x, y))).nearest(p, dir, NO_WAY_M);
  }

  private heightOf({ base, offset }: DeckPoint) {
    return base * this.exaggeration + offset;
  }
  /** How far a deck is above the ground, or a tunnel below it. */
  private gapOf(spot: Spot) {
    const gap = this.heightOf(spot) - spot.ground * this.exaggeration;
    return spot.deck.buried ? -gap : gap;
  }

  /** The decks at a point of a line that runs in this direction: of each height the nearest one. */
  private spotsAt(p: Point, dir: Point): Spot[] {
    const spots: Spot[] = [];
    if (!this.isNear(...p)) return spots;
    const at = { x: p[0], y: p[1] };
    const found: { segment: Segment; t: number; d: number }[] = [];
    const beyond = new Map<DeckCourse, number>();
    for (const segment of this.segments.near(...p)) {
      const { a, b, deck, first, last } = segment;
      const hit = closestWithin(at, a, b, deck.half + REACH_M);
      if (!hit) continue;
      const along = (p[0] - a.x) * (b.x - a.x) + (p[1] - a.y) * (b.y - a.y);
      if ((first && along < 0) || (last && along > (b.x - a.x) ** 2 + (b.y - a.y) ** 2)) beyond.set(deck, Math.min(hit.d, beyond.get(deck) ?? Infinity));
      else found.push({ segment, ...hit });
    }
    for (const { segment, t, d } of found) {
      const { a, b, deck, open } = segment;
      // Beyond the end of the deck: what comes before the end is within reach, too, but farther away.
      if (d >= (beyond.get(deck) ?? Infinity)) continue;
      const cost = d + (deck.track ? TRACK_M : 0) + (isAlong(dir, [a.x, a.y], [b.x, b.y]) ? 0 : ACROSS_M);
      const spot: Spot = { ...between(a, b, t), deck, aside: d, cost, open };
      const same = spots.findIndex((s) => Math.abs(this.heightOf(s) - this.heightOf(spot)) < JUMP_M);
      if (same < 0) spots.push(spot);
      else if (cost < spots[same].cost) spots[same] = spot;
    }
    return spots;
  }

  /** The points of the line and, near the decks, some in between. */
  private samplesOf(line: Point[]): Sample[] {
    const samples: Sample[] = [{ p: line[0], at: 0, index: 0 }];
    let at = 0;
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1], line[i]];
      const d = distance(a, b);
      const near = d ? clipLine([a, b], this.box)[0]?.points : undefined;
      if (near) {
        const [from, to] = near.map((p) => distance(a, p) / d);
        const n = Math.ceil(((to - from) * d) / STEP_M);
        for (let k = 0; k <= n; k++) {
          const t = mix(from, to, k / n);
          if (t > 1e-6 && t < 1 - 1e-6) samples.push({ p: [mix(a[0], b[0], t), mix(a[1], b[1], t)], at: at + t * d });
        }
      }
      samples.push({ p: b, at: (at += d), index: i });
    }
    return samples;
  }

  /** Where the line goes at each sample, as a unit vector. */
  private directions(samples: Sample[]): Point[] {
    let [i, j] = [0, 0];
    return samples.map(({ at }, k) => {
      while (samples[i + 1].at <= at - DIRECTION_M) i++;
      while (j < samples.length - 1 && (samples[j].at < at + DIRECTION_M || j <= k)) j++;
      const [a, b] = [samples[Math.min(i, Math.max(0, k - 1))].p, samples[j].p];
      const d = distance(a, b) || 1;
      return [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
    });
  }

  private isLevel(a: Sample, b: Sample, from: Spot, to: Spot) {
    return Math.abs(this.heightOf(from) - this.heightOf(to)) <= JUMP_M + JUMP_PER_M * (b.at - a.at);
  }

  /** What it takes to get between a deck and the ground; undefined is the ground. */
  private leap(spot: Spot | undefined): number {
    if (!spot || spot.open || this.gapOf(spot) <= HANGS_M) return 0;
    return spot.deck.buried ? NEVER : LEAP;
  }
  /** What it takes to get from one place to the next. */
  private step(a: Sample, b: Sample, from: Spot | undefined, to: Spot | undefined): number {
    if (from && to) return this.isLevel(a, b, from, to) ? 0 : from.deck.buried || to.deck.buried ? NEVER : LEAP;
    return this.leap(from ?? to);
  }

  /**
   * Which deck the line is on at each sample, if any: that which is nearest all along, not at each point. A recorded
   * line changes sides all the time, but nobody leaps from the lower deck of a bridge to the upper one, and a street
   * below an elevated road has the same course but never gets up there.
   */
  private follow(samples: Sample[]) {
    const directions = this.directions(samples);
    interface Place {
      spot?: Spot;
      cost: number;
      before?: Place;
    }
    let last: Place[] = [];
    samples.forEach((sample, i) => {
      const spots: (Spot | undefined)[] = this.spotsAt(sample.p, directions[i]);
      // Still on the ground.
      if (i && i < samples.length - 1 && !spots.length && last.length === 1) return void (last = [{ cost: last[0].cost, before: last[0] }]);
      const way = spots.length ? this.nearestWay(sample.p, directions[i]) : 0;
      last = [...spots, undefined].map((spot): Place => {
        let own = spot ? spot.cost - (this.gapOf(spot) <= HANGS_M ? TIE_M : 0) : way;
        if (!i || i === samples.length - 1) own += Math.min(this.leap(spot), LEAP) / 2;
        let best: Place | undefined;
        for (const before of last) {
          const cost = before.cost + this.step(samples[i - 1], sample, before.spot, spot) + own;
          if (!best || cost < best.cost) best = { spot, cost, before };
        }
        return best ?? { spot, cost: own };
      });
    });
    let place: Place | undefined = last.reduce((a, b) => (b.cost < a.cost ? b : a));
    for (let i = samples.length - 1; place; i--, place = place.before) samples[i].spot = place.spot;
  }

  /** The stretches of samples on decks, as the first and the last of each. */
  private runs(samples: Sample[]): [number, number][] {
    const runs: [number, number][] = [];
    samples.forEach((sample, i) => {
      if (!sample.spot) return;
      const run = runs[runs.length - 1];
      const before = samples[i - 1];
      const goesOn = run?.[1] === i - 1 && !before.spot!.deck.buried === !sample.spot.deck.buried;
      if (goesOn && this.isLevel(before, sample, before.spot!, sample.spot)) run[1] = i;
      else runs.push([i, i]);
    });
    return runs.filter(([from, to]) => samples[to].at - samples[from].at >= CROSSING_M);
  }

  /** What of a line lies on the decks and in the tunnels; undefined if nothing does. */
  place(line: Point[]): Placed | undefined {
    if (line.length < 2) return undefined;
    const samples = this.samplesOf(line);
    this.follow(samples);
    return this.split(samples, this.runs(samples));
  }

  /** The samples of a run, and where the line gets onto the deck before the first of them and off it after the last. */
  private whole(samples: Sample[], from: number, to: number): Sample[] {
    const [before, after] = [samples[from - 1], samples[to + 1]];
    return [
      ...(before && !before.spot ? this.edge(samples[from], before) : []),
      ...samples.slice(from, to + 1),
      ...(after && !after.spot ? this.edge(samples[to], after) : []),
    ];
  }
  private edge(on: Sample, off: Sample): Sample[] {
    const d = distance(on.p, off.p) || 1;
    const dir: Point = [(off.p[0] - on.p[0]) / d, (off.p[1] - on.p[1]) / d];
    let [t, step] = [0, 0.5];
    let last: Sample | undefined;
    for (let i = 0; i < HALVES; i++, step /= 2) {
      const next: Sample = { p: [mix(on.p[0], off.p[0], t + step), mix(on.p[1], off.p[1], t + step)], at: mix(on.at, off.at, t + step) };
      next.spot = this.spotsAt(next.p, dir).find((spot) => this.isLevel(on, next, on.spot!, spot));
      if (!next.spot) continue;
      last = next;
      t += step;
    }
    return last ? [last] : [];
  }

  /** The stretches of a run where the deck covers the ground, or that are in a tunnel below it. */
  private above(run: Sample[]): Sample[][] {
    const heightOf = ({ spot }: Sample) => this.gapOf(spot!) + (spot!.deck.buried ? -JOINT_M : JOINT_M);
    const out: Sample[][] = [];
    let stretch: Sample[] | undefined;
    run.forEach((b, i) => {
      const next = heightOf(b);
      if (!i) return void (next > 0 && out.push((stretch = [b])));
      const a = run[i - 1];
      const above = heightOf(a);
      if (above > 0 !== next > 0) {
        const t = above / (above - next);
        const p: Point = [mix(a.p[0], b.p[0], t), mix(a.p[1], b.p[1], t)];
        const cut: Sample = { p, at: mix(a.at, b.at, t), spot: { ...b.spot!, ...between(a.spot!, b.spot!, t) } };
        if (stretch) {
          stretch.push(cut);
          stretch = undefined;
        } else out.push((stretch = [cut]));
      }
      if (next > 0) stretch!.push(b);
    });
    return out.filter((s) => s.length > 1);
  }

  /** On the deck, also where the line runs beside it. */
  private onDeck(stretch: Sample[]): LiftedPoint[] {
    const [from, to] = [stretch[0].at, stretch[stretch.length - 1].at];
    return stretch.map(({ p, at, spot }) => {
      const { x, y, base, offset, ground, aside, deck } = spot!;
      const most = Math.max(deck.half - EDGE_M, EDGE_M);
      const share = aside > most ? mix(1, most / aside, smooth(Math.min(1, Math.min(at - from, to - at) / EASE_M))) : 1;
      return { x: mix(x, p[0], share), y: mix(y, p[1], share), at, base, offset, ground };
    });
  }

  private split(samples: Sample[], runs: [number, number][]): Placed | undefined {
    const stretches = runs.flatMap(([from, to]) => this.above(this.whole(samples, from, to)));
    if (!stretches.length) return undefined;
    const isBuried = stretches.map(([{ spot }]) => !!spot!.deck.buried);
    const moved = stretches.map((stretch) => this.onDeck(stretch));
    const own = samples.filter(({ index }) => index !== undefined);
    const end = own[own.length - 1];
    const rest = [...moved, undefined].flatMap((next, i): Placed["rest"] => {
      const before = moved[i - 1]?.[moved[i - 1].length - 1];
      const after = next?.[0];
      const [from, to] = [before?.at ?? 0, after?.at ?? end.at];
      // From a bridge into a tunnel the line is on the ground for a moment.
      if (to - from <= (before && after && isBuried[i - 1] === isBuried[i] ? STEP_M : SCRAP_M)) return [];
      return [
        [
          before ? [before.x, before.y] : 0,
          ...own.filter(({ at, index }) => index! > 0 && at > from && at < to).map(({ index }) => index!),
          after ? [after.x, after.y] : end.index!,
        ],
      ];
    });
    return { lifted: moved.filter((_, i) => !isBuried[i]), buried: moved.filter((_, i) => isBuried[i]), rest };
  }
}
