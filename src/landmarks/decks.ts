import type { FilterSpecification } from "maplibre-gl";
import { approaches } from "../bridges/approaches";
import { distance, familyOf, Grid, SNAP_M, closest, type Bridge, type Station } from "../bridges/network";
import type { BridgeKind, BridgePiece, Ground, Point, Road } from "../bridges/types";

/** The source layer with the decks of the bridges among the landmarks. */
export const DECK_LAYER = "landmark_deck";
/** From this zoom on the tiles of the landmarks' source have the models. The map cuts the tiles of both sources alike. */
export const MODEL_ZOOM = 15;
/** The ways on them. */
export const ON_LANDMARK = ["==", ["get", "landmark"], 1] as unknown as FilterSpecification;

/** Whether a way is on a landmark whose model its tile has. The map draws coarser tiles in the distance, there it has none. */
export const onModel = ({ properties, tileZoom = MODEL_ZOOM }: { properties?: Record<string, unknown>; tileZoom?: number }) =>
  properties?.landmark === 1 && tileZoom >= MODEL_ZOOM;

/** What the layers need to know of the landmarks. */
export interface LandmarkOptions {
  /** The source of the models. */
  source: string;
  /** Whether the models are on the map, where its tiles are of {@link MODEL_ZOOM} at least. */
  shown: () => boolean;
  /** The source that has the decks: that of the roads or a second one of the same tiles. */
  decks: () => string;
}

/** The deck of a landmark: its middle line, with heights (m) over the terrain at the landmark's anchor. */
export interface Deck {
  /** Of the landmark. */
  id: string;
  /** Terrain height at the anchor, without exaggeration. */
  ground: number;
  width: number;
  carries: string[];
  line: { p: Point; height: number }[];
}

/** A place on a deck. */
interface Spot {
  deck: Deck;
  height: number;
  /** Distance from the middle line. */
  aside: number;
}

/** What a way is before its end lies on a deck: the height it has to meet there. */
export interface Meeting {
  base: number;
  camber: number;
}

/** A way of the tiles as the decks divide it. */
export interface Divided {
  /** On a deck, with its height at each point. */
  lifted: { points: Point[]; spots: Spot[] }[];
  rest: Point[][];
}

/** A way runs on a deck up to this far (m) outside its width: sidewalks are drawn beside the bridge at times. */
const BESIDE_M = 2;
/** ... and in its direction (cosine). */
const ALONG = 0.85;
/** Decks this far (m) apart in height lie over each other. */
const STACKED_M = 3;
/** Distance (m) between two points on a deck. */
const STEP_M = 4;
/** What is shorter (m) is a scrap at the end of a deck. */
const SCRAP_M = 1;
/** The lines lie this far (m) above the deck's middle: its surface is not quite even, sidewalks are higher. */
const ABOVE_M = 0.25;
/** Between the end of a deck and the ground a way climbs no steeper than this (m per m), if there is room. */
const GRADE = 0.08;
/** ... and steeper than this it does not come down at all: what leads up to a walkway high above is a tower with stairs. */
const STEEPEST = 0.3;
/** A step this low (m) may be as steep as it is. */
const LOW_M = 1;
const CELL_M = 24;

/** The decks in the properties of the source layer {@link DECK_LAYER}; tiles repeat them. */
export function decksOf(features: Record<string, unknown>[], toLocal: (lngLat: number[]) => Point, ground: Ground): Deck[] {
  const seen = new Set<string>();
  return features.flatMap((properties): Deck[] => {
    const { id, line, width, carries, anchor_lng, anchor_lat } = properties;
    const key = `${id}|${line}`;
    if (seen.has(key) || typeof line !== "string") return [];
    seen.add(key);
    const points = line.split(";").map((p) => p.split(",").map(Number));
    const at = ground(...toLocal([Number(anchor_lng), Number(anchor_lat)]));
    if (at === undefined || points.length < 2 || points.some((p) => p.length !== 3 || p.some((v) => !Number.isFinite(v)))) return [];
    return [
      {
        id: String(id),
        ground: at,
        width: Number(width),
        carries: String(carries ?? "road").split(","),
        line: points.map(([lng, lat, height]) => ({ p: toLocal([lng, lat]), height })),
      },
    ];
  });
}

const CARRIED = { road: "road", track: "rail", path: "path" } as const;

/** Where a point of a way that runs in the direction `dir` (a unit vector) lies on a deck. */
function spotOn(deck: Deck, [x, y]: Point, dir: Point): Spot | undefined {
  let best: Spot | undefined;
  const { line } = deck;
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1].p, line[i].p];
    const length = distance(a, b);
    if (!length) continue;
    const [ux, uy] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const along = (x - a[0]) * ux + (y - a[1]) * uy;
    if ((i === 1 && along < 0) || (i === line.length - 1 && along > length) || Math.abs(ux * dir[0] + uy * dir[1]) < ALONG) continue;
    const { t, d } = closest([x, y], a, b);
    if (d > deck.width / 2 + BESIDE_M || (best && best.aside <= d)) continue;
    best = { deck, aside: d, height: line[i - 1].height + (line[i].height - line[i - 1].height) * t };
  }
  return best;
}

/** Divides ways into what runs on the decks and the rest. */
export class Decks {
  /** The layers (OSM) of the ways per landmark, lowest first: which deck of several over each other a way is on. */
  private readonly layers = new Map<string, number[]>();

  constructor(
    readonly decks: Deck[],
    ways: { points: Point[]; kind: BridgeKind; layer?: number }[],
  ) {
    const found = new Map<string, Set<number>>();
    for (const { points, layer = 0 } of ways)
      for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]];
        const d = distance(a, b);
        if (!d) continue;
        const dir: Point = [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
        for (const deck of decks)
          if (spotOn(deck, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], dir)) (found.get(deck.id) ?? found.set(deck.id, new Set()).get(deck.id)!).add(layer);
      }
    for (const [id, layers] of found)
      this.layers.set(
        id,
        [...layers].sort((a, b) => a - b),
      );
  }

  private spot(p: Point, dir: Point, kind: BridgeKind, layer: number): Spot | undefined {
    const spots = this.decks.flatMap((deck) => spotOn(deck, p, dir) ?? []);
    if (spots.length < 2) return spots[0];
    spots.sort((a, b) => a.height - b.height);
    const levels: Spot[][] = [];
    for (const s of spots) {
      const last = levels[levels.length - 1];
      if (last && s.height - last[0].height < STACKED_M) last.push(s);
      else levels.push([s]);
    }
    const own = CARRIED[familyOf(kind)];
    const takes = (level: Spot[]) => level.some(({ deck }) => deck.carries.includes(own));
    // A sidewalk under a walkway: the lowest layer is on the lowest deck, and so on. More layers than decks, counted from
    // the top: a way under the bridge or a passage through its tower has a layer of its own.
    const fit = levels.filter(takes);
    const from = fit.length ? fit : levels;
    const layers = this.layers.get(spots[0].deck.id) ?? [];
    const rank = layers.indexOf(layer) - Math.max(0, layers.length - from.length);
    const level = from[Math.max(0, Math.min(rank, from.length - 1))];
    const off = ({ deck, aside }: Spot) => aside - deck.width / 2 + (deck.carries.includes(own) ? 0 : 100);
    return level.reduce((best, s) => (off(s) < off(best) ? s : best));
  }

  divide({ points, kind, layer = 0 }: { points: Point[]; kind: BridgeKind; layer?: number }): Divided {
    const out: Divided = { lifted: [], rest: [] };
    let run: { points: Point[]; spots?: Spot[] } | undefined;
    const lengthOf = (line: Point[]) => line.reduce((sum, p, i) => (i ? sum + distance(line[i - 1], p) : 0), 0);
    const end = () => {
      if (run && lengthOf(run.points) > SCRAP_M) {
        if (run.spots) out.lifted.push({ points: run.points, spots: run.spots });
        else out.rest.push(run.points);
      }
      run = undefined;
    };
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]];
      const d = distance(a, b);
      if (d < 0.01) continue;
      const dir: Point = [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
      const at = (t: number): Point => (t <= 0 ? a : t >= 1 ? b : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      const spot = (t: number) => this.spot(at(t), dir, kind, layer);
      const n = Math.ceil(d / STEP_M);
      let [from, on] = [0, spot(0)];
      const add = (t: number, s: Spot | undefined) => {
        const last = run?.spots?.[run.spots.length - 1];
        if (!run || !run.spots !== !s || (s && last && Math.abs(s.height - last.height) > STACKED_M)) {
          end();
          run = { points: [at(from)], spots: s && [Math.abs(s.height - on!.height) > STACKED_M ? s : on!] };
        }
        run.points.push(at(t));
        if (s) run.spots!.push(s);
      };
      for (let k = 1; k <= n; k++) {
        const to = k / n;
        const next = spot(to);
        if (!on !== !next) {
          // Where the deck ends.
          let [low, high] = [from, to];
          let edge = on ?? next!;
          for (let j = 0; j < 8; j++) {
            const middle = (low + high) / 2;
            const s = spot(middle);
            if (s) edge = s;
            if (!s === !on) low = middle;
            else high = middle;
          }
          const cut = (low + high) / 2;
          add(cut, on && edge);
          [from, on] = [cut, next && edge];
        }
        add(to, next);
        [from, on] = [to, next];
      }
    }
    end();
    return out;
  }
}

/** The heights of the ways on the decks by place, for what goes on from there. */
export function meetings(ways: Bridge[]): (kind: BridgeKind, p: Point) => Meeting | undefined {
  const grid = new Grid<{ a: Station; b: Station; family: string }>(CELL_M);
  for (const { kind, stations } of ways)
    for (let i = 1; i < stations.length; i++) {
      const [a, b] = [stations[i - 1], stations[i]];
      grid.add((a.x + b.x) / 2, (a.y + b.y) / 2, { a, b, family: familyOf(kind) });
    }
  return (kind, p) => {
    let best: Meeting | undefined;
    let least = SNAP_M;
    for (const { a, b, family } of grid.near(...p)) {
      if (family !== familyOf(kind)) continue;
      const { t, d } = closest(p, [a.x, a.y], [b.x, b.y]);
      if (d < least) [best, least] = [{ base: a.base + (b.base - a.base) * t, camber: a.camber + (b.camber - a.camber) * t }, d];
    }
    return best;
  };
}

/** The ways on the decks as bridges that stand on nothing: `points` and heights of each, no way down yet. */
export function onDecks(pieces: BridgePiece[], decks: Decks, ground: Ground): { ways: Bridge[]; rest: BridgePiece[] } {
  const ways: Bridge[] = [];
  const rest: BridgePiece[] = [];
  for (const piece of pieces) {
    const { lifted, rest: others } = decks.divide(piece);
    const { points, open = [false, false], layer = 0, kind, ramp } = piece;
    const isOpen = (line: Point[]): [boolean, boolean] => [
      open[0] && distance(line[0], points[0]) < 0.01,
      open[1] && distance(line[line.length - 1], points[points.length - 1]) < 0.01,
    ];
    for (const line of others) rest.push(lifted.length ? { ...piece, points: line, open: isOpen(line) } : piece);
    for (const { points: line, spots } of lifted) {
      let at = 0;
      const stations = line.map(([x, y], i): Station => {
        if (i) at += distance(line[i - 1], line[i]);
        const { deck, height } = spots[i];
        return { x, y, at, layer, ground: ground(x, y) ?? deck.ground, base: deck.ground, camber: height + ABOVE_M };
      });
      ways.push({
        kind,
        ramp: !!ramp,
        width: spots[0].deck.width,
        length: at,
        stations,
        carried: true,
        abutment: [true, true],
        open: isOpen(line),
        approach: [0, 0],
        settled: true,
        assumed: false,
      });
    }
  }
  return { ways, rest };
}

/** Takes the ways on the decks down to the ground beyond the decks' ends, along the `ground` ways that go on there; not where another of `others` does. */
export function comeDown(ways: Bridge[], others: { points: Point[]; kind: BridgeKind }[], roads: Road[], ground: Ground, exaggeration: number) {
  const pointOf = ({ x, y }: Station): Point => [x, y];
  const lines = [...others, ...ways.map(({ kind, stations }) => ({ kind, points: stations.map(pointOf) }))];
  const tips = new Grid<{ p: Point; to: Point; family: string }>(SNAP_M);
  for (const { points, kind } of lines)
    for (const [p, to] of [points.slice(0, 2), points.slice(-2).reverse()]) tips.add(...p, { p, to, family: familyOf(kind) });
  const ends = ways.flatMap((way) =>
    ([0, 1] as const).flatMap((end) => {
      const { stations, open } = way;
      const line = end ? [...stations].reverse() : stations;
      const at = pointOf(line[0]);
      const from = pointOf(line[1]);
      // What goes on there, not what ends there as well.
      const goesOn = tips.near(...at).some(({ p, to, family }) => {
        if (family !== familyOf(way.kind) || distance(p, at) >= SNAP_M) return false;
        return (at[0] - from[0]) * (to[0] - p[0]) + (at[1] - from[1]) * (to[1] - p[1]) > 0;
      });
      if (open[end] || goesOn) return [];
      const { base, camber, ground: below } = line[0];
      const gap = Math.abs((base - below) * exaggeration + camber);
      return [{ way, end, at, from, kind: way.kind, length: way.length, gap, room: gap / GRADE }];
    }),
  );
  approaches(ends, roads, ground).forEach((line, i) => {
    if (!line.length) return;
    const { way, end, at, gap } = ends[i];
    const last = way.stations[end ? way.stations.length - 1 : 0];
    const dense = [at, ...line].flatMap((p, k, all) => {
      if (!k) return [];
      const a = all[k - 1];
      const n = Math.max(1, Math.ceil(distance(a, p) / STEP_M));
      return Array.from({ length: n }, (_, j): Point => [a[0] + ((p[0] - a[0]) * (j + 1)) / n, a[1] + ((p[1] - a[1]) * (j + 1)) / n]);
    });
    let away = 0;
    const aways = dense.map((p, k) => (away += distance(k ? dense[k - 1] : at, p)));
    const added = dense.map(([x, y], k): Station => {
      const t = aways[k] / away;
      const share = t * t * (3 - 2 * t);
      const below = ground(x, y) ?? last.ground;
      return { ...last, x, y, at: aways[k], ground: below, base: last.base + (below - last.base) * share, camber: last.camber * (1 - share) };
    });
    if (gap > away * STEEPEST && gap > LOW_M) return;
    way.approach[end] = away;
    if (end) way.stations = [...way.stations, ...added.map((s) => ({ ...s, at: way.length + s.at }))];
    else way.stations = [...added.reverse().map((s) => ({ ...s, at: away - s.at })), ...way.stations.map((s) => ({ ...s, at: s.at + away }))];
    way.length += away;
  });
}
