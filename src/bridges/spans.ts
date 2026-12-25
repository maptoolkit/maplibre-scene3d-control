import { closest, familyOf, type Bridge, type Station } from "./network";
import { BRIDGE_PROFILES, type BridgeProfile, type LongSpanForm, type Point } from "./types";

/** Decks with less than this (m) between them share one construction. */
const GROUP_GAP_M = 14;
/** Decks whose heights differ by more than this (m) do not. */
const GROUP_HEIGHT_M = 3;
/** Dry stretches up to this length (m) in the water, such as a pier's island, do not end it. */
const ISLAND_M = 20;
/** Longer water than this (m) is crossed on many piers, as a causeway. */
const LONGEST_M = 2500;
/** A row of arches: each of them spans at most this (m). */
const ARCH_BAY_M = 180;
/** Pylons keep at least this share of the bridge's length behind them, for the cables on their other side. */
const BACK_SPAN = 0.18;
/** A valley as deep as this (m) can have an arch under the deck, from slope to slope, with a span within these limits. */
const VALLEY_M = 30;
const VALLEY_SPAN = { min: 60, max: 220 };
/** Rise of that arch as a share of its span: the best one and the limits. */
const VALLEY_RISE = { min: 0.18, best: 0.3, max: 0.5 };

/** `deck-arch`: an arch under the deck. `hung`: nothing but free of piers, the lower deck of a bridge with a long span. */
export type SpanForm = LongSpanForm | "deck-arch" | "hung";

/** The stretch of a bridge that needs more than a girder. Distances along the bridge; they can lie beyond its loaded part. */
export interface Span {
  form: SpanForm;
  from: number;
  to: number;
  /** Arches in a row. */
  bays: number;
  /** Of an arch under the deck (m). */
  rise: number;
  /** To the left and right of the axis: where the arch, cables and pylon legs stand; undefined where another deck of the group goes on. */
  planes: [left: number | undefined, right: number | undefined];
  /** To the left and right: how far beams across the group are this bridge's to draw. */
  reach: [left: number, right: number];
}

/** A span by its place, to know it again when only a part of its bridge is loaded. */
export interface KnownSpan extends Pick<Span, "form" | "bays" | "rise"> {
  family: string;
  start: Point;
  end: Point;
}

const deckOf = (s: Station) => s.base + s.camber;
/** A path goes along with a road or a railway, never the other way round. */
const isPath = (b: Bridge) => familyOf(b.kind) === "path";

/** Distance along the bridge and to its left of the place closest to `p`; past its ends it goes on straight. */
function locate({ stations, length }: Bridge, p: Point): { at: number; side: number; height: number } {
  let best = { at: 0, side: Infinity, height: 0, d: Infinity };
  for (let i = 1; i < stations.length; i++) {
    const [a, b] = [stations[i - 1], stations[i]];
    const { t, d } = closest(p, [a.x, a.y], [b.x, b.y]);
    if (d >= best.d) continue;
    const l = b.at - a.at || 1;
    const [ux, uy] = [(b.x - a.x) / l, (b.y - a.y) / l];
    const along = (p[0] - a.x) * ux + (p[1] - a.y) * uy;
    const beyond = (i === 1 && along < 0) || (i === stations.length - 1 && along > l);
    best = { at: a.at + (beyond ? along : t * l), side: (p[1] - a.y) * ux - (p[0] - a.x) * uy, height: deckOf(a) + (deckOf(b) - deckOf(a)) * t, d };
  }
  if (best.at < 0 || best.at > length) return best;
  return { ...best, side: Math.sign(best.side) * best.d };
}

function pointAt({ stations }: Bridge, at: number): Point {
  let i = 1;
  while (i < stations.length - 1 && stations[i].at < at) i++;
  const [a, b] = [stations[i - 1], stations[i]];
  const t = (at - a.at) / (b.at - a.at || 1);
  return [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t];
}

/** The longest stretch over water, if the bridge shows both of its shores. */
function waterStretch({ stations, abutment }: Bridge, isWater: (p: Point) => boolean): [number, number] | undefined {
  const runs: [number, number][] = [];
  stations.forEach((s, i) => {
    if (!isWater([s.x, s.y])) return;
    const run = runs[runs.length - 1];
    if (run && s.at - stations[run[1]].at <= ISLAND_M) run[1] = i;
    else runs.push([i, i]);
  });
  const last = stations.length - 1;
  const length = ([i, j]: [number, number]) => stations[j].at - stations[i].at;
  const run = runs.sort((a, b) => length(b) - length(a))[0];
  if (!run || (run[0] === 0 && !abutment[0]) || (run[1] === last && !abutment[1])) return undefined;
  return [stations[run[0]].at, stations[run[1]].at];
}

type Choice = Pick<Span, "form" | "from" | "to" | "bays" | "rise">;

/** What the length over water or the depth of the valley makes plausible; mostly nothing: girders on piers. */
function choose(bridge: Bridge, isWater: (p: Point) => boolean): Choice | undefined {
  const { stations, length, abutment } = bridge;
  const { longSpans, hangsFrom }: BridgeProfile = BRIDGE_PROFILES[bridge.kind];
  const clear = stations.map((s) => deckOf(s) - s.ground);
  const height = Math.max(...clear);
  if (hangsFrom !== undefined && height > hangsFrom) return bridge.settled ? { form: "suspension", from: 0, to: length, bays: 1, rise: 0 } : undefined;
  if (!longSpans?.length) return undefined;

  const water = length >= longSpans[0].from ? waterStretch(bridge, isWater) : undefined;
  if (water) {
    let [from, to] = water;
    const width = to - from;
    const form = longSpans.filter((s) => width >= s.from).pop()?.form;
    if (form && width <= LONGEST_M) {
      if (form === "arch") {
        const bays = Math.ceil(width / ARCH_BAY_M);
        // Under the deck where it is high enough.
        const rise = width / bays / 6;
        const lowest = Math.min(...clear.filter((_, i) => stations[i].at >= from && stations[i].at <= to));
        return { form: lowest > rise + 8 ? "deck-arch" : "arch", from, to, bays, rise };
      }
      from = Math.max(from, length * BACK_SPAN);
      to = Math.min(to, length * (1 - BACK_SPAN));
      return { form, from, to, bays: 1, rise: 0 };
    }
  }

  if (familyOf(bridge.kind) !== "road" || height < VALLEY_M || !abutment[0] || !abutment[1]) return undefined;
  const deepest = clear.indexOf(height);
  let best: Choice | undefined;
  let off = Infinity;
  for (let share = 0.85; share > 0.3; share -= 0.05) {
    const rise = height * share;
    let [i, j] = [deepest, deepest];
    while (i > 0 && clear[i - 1] >= rise) i--;
    while (j < clear.length - 1 && clear[j + 1] >= rise) j++;
    const [from, to] = [stations[i].at, stations[j].at];
    const ratio = rise / (to - from);
    if (to - from < VALLEY_SPAN.min || to - from > VALLEY_SPAN.max || ratio < VALLEY_RISE.min || ratio > VALLEY_RISE.max) continue;
    if (Math.abs(ratio - VALLEY_RISE.best) >= off) continue;
    off = Math.abs(ratio - VALLEY_RISE.best);
    best = { form: "deck-arch", from, to, bays: 1, rise };
  }
  return best;
}

/**
 * The bridges with a stretch too long for girders on piers: over wide water, or a valley made for an arch. Decks side by
 * side share one construction. `known` are spans from before, which stay as they are, also where only a part of the
 * bridge is loaded; `found` are the new ones.
 */
export function longSpans(bridges: Bridge[], isWater: (p: Point) => boolean, known: KnownSpan[] = []): { spans: Map<Bridge, Span>; found: KnownSpan[] } {
  const spans = new Map<Bridge, Span>();
  const found: KnownSpan[] = [];
  const candidates = bridges.filter((b) => !b.ramp && !b.carried && b.kind !== "steps").sort((a, b) => +isPath(a) - +isPath(b) || b.length - a.length);

  /** The decks beside, above and below at the middle of the span. */
  const around = (leader: Bridge, { from, to }: Choice) => {
    const at = Math.max(0, Math.min(leader.length, (from + to) / 2));
    const [p, q] = [pointAt(leader, at), pointAt(leader, at + 1)];
    const { height } = locate(leader, p);
    return bridges.flatMap((bridge) => {
      if (!bridge.stations.some((s) => Math.abs(s.x - p[0]) < 110 && Math.abs(s.y - p[1]) < 110)) return [];
      const here = locate(bridge, p);
      if (here.at < 0 || here.at > bridge.length || Math.abs(here.side) > 100) return [];
      const step = locate(bridge, q).at - here.at;
      return [
        { bridge, direction: Math.sign(step) || 1, parallel: Math.abs(step) > 0.97, side: -here.side * (Math.sign(step) || 1), above: here.height - height },
      ];
    });
  };
  /** Whether a deck passes over the span, where cables or an arch would go through it. */
  const isUnder = (leader: Bridge, { from, to }: Choice) => {
    const reach = leader.width / 2 + 4;
    const [xs, ys] = [leader.stations.map((s) => s.x), leader.stations.map((s) => s.y)];
    const [x0, x1, y0, y1] = [Math.min(...xs) - reach, Math.max(...xs) + reach, Math.min(...ys) - reach, Math.max(...ys) + reach];
    return bridges.some(
      (b) =>
        b !== leader &&
        b.stations.some((s) => {
          if (s.x < x0 || s.x > x1 || s.y < y0 || s.y > y1) return false;
          const here = locate(leader, [s.x, s.y]);
          return here.at > from && here.at < to && Math.abs(here.side) < reach && deckOf(s) - here.height > GROUP_HEIGHT_M;
        }),
    );
  };

  const settle = (leader: Bridge, choice: Choice) => {
    const beside = around(leader, choice);
    // From the leader outwards, as long as the next deck is close.
    const group = beside.filter(({ bridge }) => bridge === leader);
    for (const sign of [1, -1]) {
      let edge = leader.width / 2;
      const next = beside
        .filter(
          ({ bridge, parallel, side, above }) =>
            bridge !== leader &&
            parallel &&
            !bridge.ramp &&
            (!isPath(leader) || isPath(bridge)) &&
            Math.sign(side) === sign &&
            Math.abs(above) < GROUP_HEIGHT_M,
        )
        .sort((a, b) => Math.abs(a.side) - Math.abs(b.side));
      for (const deck of next) {
        if (Math.abs(deck.side) - deck.bridge.width / 2 - edge > GROUP_GAP_M) break;
        edge = Math.max(edge, Math.abs(deck.side) + deck.bridge.width / 2);
        group.push(deck);
      }
    }
    group.sort((a, b) => a.side - b.side);
    const ends = [pointAt(leader, choice.from), pointAt(leader, choice.to)];
    const stretchOf = (bridge: Bridge) => {
      const [from, to] = ends.map((p) => locate(bridge, p).at).sort((a, b) => a - b);
      return { from, to };
    };
    const standing = group.filter(({ bridge }) => !bridge.carried);
    const outermost = [Math.min(...group.map((d) => d.side - d.bridge.width / 2)), Math.max(...group.map((d) => d.side + d.bridge.width / 2))];
    standing.forEach(({ bridge, side, direction }, i) => {
      if (spans.has(bridge)) return;
      const [right, left] = [standing[i - 1], standing[i + 1]];
      // Seen along the leader, whose left is positive.
      const planes: Span["planes"] = [left ? undefined : outermost[1] - side, right ? undefined : side - outermost[0]];
      const reach: Span["reach"] = [left ? (left.side - side) / 2 : outermost[1] - side, right ? (side - right.side) / 2 : side - outermost[0]];
      if (direction < 0) {
        planes.reverse();
        reach.reverse();
      }
      spans.set(bridge, { ...choice, ...stretchOf(bridge), planes, reach });
    });
    for (const { bridge, parallel, side, above } of beside)
      if (parallel && above <= -GROUP_HEIGHT_M && Math.abs(side) < (leader.width + bridge.width) / 2 && !spans.has(bridge))
        spans.set(bridge, { ...choice, ...stretchOf(bridge), form: "hung", planes: [undefined, undefined], reach: [0, 0] });
  };

  for (const { family, start, end, form, bays, rise } of known) {
    const middle: Point = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2];
    for (const bridge of candidates) {
      if (spans.has(bridge) || familyOf(bridge.kind) !== family) continue;
      const [a, b] = [locate(bridge, start), locate(bridge, end)];
      if (Math.min(...[a, b, locate(bridge, middle)].map((p) => Math.abs(p.side))) > 3) continue;
      const [from, to] = [Math.min(a.at, b.at), Math.max(a.at, b.at)];
      if (to <= 0 || from >= bridge.length || to - from < 0.9 * Math.hypot(end[0] - start[0], end[1] - start[1])) continue;
      settle(bridge, { form, bays, rise, from, to });
      break;
    }
  }
  for (const bridge of candidates) {
    if (spans.has(bridge)) continue;
    const choice = choose(bridge, isWater);
    if (!choice || (choice.form !== "deck-arch" && isUnder(bridge, choice))) continue;
    settle(bridge, choice);
    const { form, bays, rise, from, to } = choice;
    if (bridge.settled) found.push({ family: familyOf(bridge.kind), form, bays, rise, start: pointAt(bridge, from), end: pointAt(bridge, to) });
  }
  return { spans, found };
}
