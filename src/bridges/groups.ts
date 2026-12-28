import { familyOf, Grid, type Bridge, type Station } from "./network";
import type { Steps } from "../mesh";
import type { BridgeKind } from "./types";

/** The outlines of bridges (`man_made=bridge`) of a layer around a point, by their ids. */
export type OutlinesAt = (x: number, y: number, layer: number) => readonly (string | number)[];

/** In one outline a way belongs to the next one up to this distance (m) from axis to axis. */
const REACH_M = 24;
/** Without an outline they do where their decks touch, up to this gap (m) ... */
const TOUCH_GAP_M = 1.5;
/** ... if they are at about the same height (m) anyway ... */
const SAME_LEVEL_M = 3;
/** ... and that for this share of the shorter one. */
const TOUCH_SHARE = 0.6;
/** They run along each other like this (cosine). */
const ALONG = 0.95;
/** A way that only shares its bridge for less than this (m), and not for half its length, stays as it is. */
const SHORTEST_M = 20;
/** Towards an end on the ground, and beyond the common bridge, a way gets to its own height no steeper than this (m per m). */
const EASE = 0.06;
/** Stairs rise as much in one metre as other ways in this many. */
const STEPS_COUNT = 8;
/** The deck stays this far (m) above the terrain between its ends. */
const ABOVE_GROUND_M = 0.3;

/** What the others go by: main roads before tracks before small roads before paths. */
const RANK: readonly BridgeKind[] = [
  "motorway",
  "trunk",
  "primary",
  "secondary",
  "tertiary",
  "railway",
  "light_rail",
  "minor",
  "service",
  "track",
  "tram",
  "path",
];

/** The heights of the main way that a station gets. */
interface Target {
  host: Bridge;
  base: number;
  camber: number;
  /** How far (m) the main way's nearest abutment is. */
  away: number;
}

/** The way (m) from every junction to the nearest end on the ground; stairs get there in less. */
function awaysOf(bridges: Bridge[], ends: [number, number][]): Map<Bridge, [start: number, end: number]> {
  const away = new Map<number, number>();
  const own = new Map<number, number[]>();
  const queue: number[] = [];
  ends.forEach((nodes, b) =>
    nodes.forEach((n, k) => {
      (own.get(n) ?? own.set(n, []).get(n)!).push(b);
      if (!bridges[b].abutment[k]) return;
      away.set(n, 0);
      queue.push(n);
    }),
  );
  for (const n of queue)
    for (const b of own.get(n)!) {
      const { kind, length } = bridges[b];
      const to = ends[b][0] === n ? ends[b][1] : ends[b][0];
      const d = away.get(n)! + length * (kind === "steps" ? STEPS_COUNT : 1);
      if (d >= (away.get(to) ?? Infinity)) continue;
      away.set(to, d);
      queue.push(to);
    }
  return new Map(bridges.map((bridge, b) => [bridge, ends[b].map((n) => away.get(n) ?? Infinity) as [number, number]]));
}

/** The layer of a bridge: many ways on one, trams above all, have the tag `bridge` without a `layer`, next to others that say 1. */
export const levelOf = (layer: number) => layer || 1;

/** Whether both stations lie in one outline. */
export const sharesOutline = (a: Pick<Station, "outlines">, b: Pick<Station, "outlines">) =>
  !!a.outlines && !!b.outlines && a.outlines.some((id) => b.outlines!.includes(id));

/**
 * Ways side by side on one bridge, such as a road with a railway and a footway, which OSM maps as a bridge each: all of
 * them get the heights of the main one, and their stations know it as their `host`. An outline around two ways tells
 * that they are on one bridge, one around each that they are not. Where nobody mapped any, decks that touch are one.
 * `share` puts what a road's deck carries at its height again.
 */
export function* joinDecks(bridges: Bridge[], ends: [number, number][], outlinesAt: OutlinesAt, share: () => void): Steps<void> {
  const rank = new Map(bridges.map((bridge) => [bridge, RANK.indexOf(bridge.kind)]));
  const order = bridges
    .filter((bridge) => rank.get(bridge)! >= 0 && !bridge.ramp)
    // Of two alike the one whose height is known, not one that goes on out of view.
    .sort((a, b) => rank.get(a)! - rank.get(b)! || +b.settled - +a.settled || b.length - a.length);
  const places = new Map(order.map((bridge, i) => [bridge, i]));
  const grid = new Grid<{ bridge: Bridge; i: number }>(REACH_M);
  const aways = awaysOf(bridges, ends);
  /** The way from a point of a bridge to the ground. */
  const awayFromGround = (bridge: Bridge, at: number) => {
    const [start, end] = aways.get(bridge)!;
    return Math.min(start + at, end + bridge.length - at);
  };
  const outlinesOf = (s: Station) => (s.outlines ??= outlinesAt(s.x, s.y, s.layer));

  /** By how much each station of a bridge moves; undefined where it is on its own. */
  const moves = new Map<Bridge, (Move | undefined)[]>();
  const before = new Map(order.map((bridge) => [bridge, bridge.stations.map(({ base, camber }): Move => ({ base, camber }))]));
  for (const [index, bridge] of order.entries()) {
    if (index % 20 === 19) yield;
    const { stations, length, approach } = bridge;
    const found = stations.map((s, k) => {
      if (s.at < approach[0] - 0.01 || s.at > length - approach[1] + 0.01) return undefined;
      return targetOf(bridge, s, k);
    });
    const shared = (list: (Target | undefined)[]) => list.reduce((sum, t, k) => sum + (t && k && list[k - 1] ? stations[k].at - stations[k - 1].at : 0), 0);
    const inOutline = found.map((t) => t?.outline);
    const touching = found.map((t) => t?.touching);
    const own = length - approach[0] - approach[1];
    const enough = (list: (Target | undefined)[], share: number) => shared(list) >= share * own;
    const useOutline = enough(inOutline, 0.5) || shared(inOutline) >= SHORTEST_M;
    const useTouching = enough(touching, TOUCH_SHARE);
    const targets = found.map((t) => (useOutline && t?.outline) || (useTouching && t?.touching) || undefined);
    if (targets.some(Boolean)) {
      stations.forEach((s, k) => (s.host = targets[k]?.host));
      if (!bridge.carried)
        moves.set(
          bridge,
          targets.map((t, k) => {
            if (!t) return undefined;
            // Both may come down to the ground here, each to its own.
            const most = Math.min(t.away, awayFromGround(bridge, stations[k].at)) * EASE;
            const [base, camber] = [t.base - stations[k].base, t.camber - stations[k].camber];
            const share = Math.min(1, most / (Math.abs(base + camber) || 1));
            return { base: base * share, camber: camber * share };
          }),
        );
      moves.get(bridge)?.forEach((move, k) => move && shift(stations[k], move));
    }
    for (let i = 1; i < stations.length; i++) grid.add((stations[i - 1].x + stations[i].x) / 2, (stations[i - 1].y + stations[i].y) / 2, { bridge, i });
  }
  if (!moves.size) return;
  yield;
  const takesAlong = order.some(({ carried }) => carried) && [...moves.keys()].some(({ kind }) => familyOf(kind) === "road");
  if (takesAlong) share();
  yield;
  // Those on a road's deck go with it all along.
  for (const bridge of order) if (bridge.carried) moves.set(bridge, minus(bridge));
  // As they were, with what every station moves by.
  for (const [bridge, list] of moves) if (!bridge.carried) bridge.stations.forEach((s, k) => list[k] && Object.assign(s, before.get(bridge)![k]));
  easeOut(
    bridges,
    ends,
    moves,
    [...order].sort((a, b) => +b.carried - +a.carried),
  );
  yield;
  if (takesAlong) share();

  function minus(bridge: Bridge) {
    const was = before.get(bridge)!;
    return bridge.stations.map((s, k): Move => ({ base: s.base - was[k].base, camber: s.camber - was[k].camber }));
  }

  function targetOf(bridge: Bridge, s: Station, k: number): { outline?: Target; touching?: Target } | undefined {
    const { stations } = bridge;
    const [p, q] = [stations[Math.max(0, k - 1)], stations[Math.min(stations.length - 1, k + 1)]];
    const [dx, dy] = [q.x - p.x, q.y - p.y];
    const l = Math.hypot(dx, dy) || 1;
    let outline: Beside | undefined;
    let touching: Beside | undefined;
    // Asked for every station of every bridge: the cheap questions first, and nothing made until it is needed.
    for (const { bridge: host, i } of grid.near(s.x, s.y)) {
      const b = host.stations[i];
      if (levelOf(b.layer) !== levelOf(s.layer)) continue;
      const a = host.stations[i - 1];
      const ex = b.x - a.x;
      const ey = b.y - a.y;
      const m2 = ex * ex + ey * ey || 1;
      const along = ex * dx + ey * dy;
      if (along * along < ALONG * ALONG * l * l * m2) continue;
      const t = Math.max(0, Math.min(1, ((s.x - a.x) * ex + (s.y - a.y) * ey) / m2));
      const x = a.x + ex * t - s.x;
      const y = a.y + ey * t - s.y;
      // Not one that ends before it gets here.
      if (x * x + y * y > REACH_M * REACH_M || Math.abs(x * dx + y * dy) > 1.5 * l) continue;
      const near = t < 0.5 ? a : b;
      // One that has a main way itself passes it on.
      const order = places.get(near.host ?? host)!;
      const d = Math.hypot(x, y);
      if (outline && (order > outline.order || (order === outline.order && d >= outline.d))) continue;
      const beside: Beside = { host, a, b, t, d, order, root: near.host ?? host };
      const [mine, its] = [outlinesOf(s), outlinesOf(near)];
      if (mine.length || its.length) {
        if (sharesOutline(s, near)) outline = beside;
      } else if (
        d - (bridge.width + host.width) / 2 < TOUCH_GAP_M &&
        !(familyOf(bridge.kind) === "path" && familyOf(host.kind) === "path") &&
        Math.abs(mix(a.base + a.camber, b.base + b.camber, t) - s.base - s.camber) < SAME_LEVEL_M &&
        (!touching || order < touching.order || (order === touching.order && d < touching.d))
      )
        touching = beside;
    }
    const heightsOf = ({ host, root, a, b, t }: Beside): Target => ({
      host: root,
      base: mix(a.base, b.base, t),
      camber: mix(a.camber, b.camber, t),
      away: awayFromGround(host, mix(a.at, b.at, t)),
    });
    return outline || touching ? { outline: outline && heightsOf(outline), touching: touching && heightsOf(touching) } : undefined;
  }
}

/** A stretch of another bridge beside a station, and the main way of that one. */
interface Beside {
  host: Bridge;
  root: Bridge;
  a: Station;
  b: Station;
  t: number;
  d: number;
  order: number;
}
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
type Move = { base: number; camber: number };
const sizeOf = ({ base, camber }: Move) => Math.abs(base + camber) || Math.abs(base) + Math.abs(camber);
/** A move that is less by `less` metres. */
const shrunk = (move: Move, less: number): Move | undefined => {
  const size = sizeOf(move);
  return size - less > 0.01 ? { base: (move.base * (size - less)) / size, camber: (move.camber * (size - less)) / size } : undefined;
};

/**
 * Where a way that has moved goes on alone it gets back to its own height, and takes along what joins it there. `moves`
 * are those of the ways on common bridges, undefined where they are alone; `first` tells whose a junction follows.
 */
function easeOut(bridges: Bridge[], ends: [number, number][], moves: Map<Bridge, (Move | undefined)[]>, first: Bridge[]) {
  const index = new Map(bridges.map((bridge, b) => [bridge, b]));
  const own = new Map<number, number[]>();
  ends.forEach((nodes, b) => nodes.forEach((n) => (own.get(n) ?? own.set(n, []).get(n)!).push(b)));
  // What every junction moves by: as the most important of the ways there that lie on a common bridge ...
  const at = new Map<number, Move>();
  for (const bridge of first) {
    const list = moves.get(bridge);
    if (!list) continue;
    ends[index.get(bridge)!].forEach((n, k) => {
      const move = list[k ? list.length - 1 : 0];
      if (move && !at.has(n)) at.set(n, move);
    });
  }
  const settled = new Set(at.keys());
  const queue = [...settled];
  // ... or as what is left of a move that began farther away.
  const offer = (n: number, move: Move | undefined) => {
    if (!move || settled.has(n) || (at.has(n) && sizeOf(at.get(n)!) >= sizeOf(move) - 0.01)) return;
    at.set(n, move);
    queue.push(n);
  };
  for (const [bridge, list] of moves) {
    const { stations, length } = bridge;
    ends[index.get(bridge)!].forEach((n, k) => {
      const i = k ? list.reduce((last, move, j) => (move ? j : last), -1) : list.findIndex(Boolean);
      if (i >= 0) offer(n, shrunk(list[i]!, (k ? length - stations[i].at : stations[i].at) * EASE));
    });
  }
  for (const n of queue)
    for (const b of own.get(n)!) {
      const { length, abutment } = bridges[b];
      if (moves.has(bridges[b])) continue;
      const k = ends[b][0] === n ? 1 : 0;
      if (!abutment[k]) offer(ends[b][k], shrunk(at.get(n)!, length * EASE));
    }

  const none: Move = { base: 0, camber: 0 };
  bridges.forEach((bridge, b) => {
    const { stations, length, abutment, carried } = bridge;
    const list = moves.get(bridge);
    if (carried || (!list && !ends[b].some((n) => at.has(n)))) return;
    // Between two common stretches from the one to the other, else back to its own height.
    const known = list?.flatMap((move, k) => (move ? [{ at: stations[k].at, move }] : [])) ?? [];
    let j = -1;
    const eased = stations.map((s, k): Move => {
      if (list?.[k]) return { ...list[k] };
      while (j < known.length - 1 && known[j + 1].at <= s.at) j++;
      const [from, to] = [known[j], known[j + 1]];
      const before = from && shrunk(from.move, (s.at - from.at) * EASE);
      const after = to && shrunk(to.move, (to.at - s.at) * EASE);
      return { ...((before && (!after || sizeOf(before) >= sizeOf(after)) ? before : after) ?? none) };
    });
    // Where the main way changes it goes from one to the other as gently.
    if (list) for (const key of ["base", "camber"] as const) soften(stations, eased, key);
    // All at a junction meet at one height.
    const rest = ends[b].map((n, k) => {
      const mine = eased[k ? eased.length - 1 : 0];
      if (abutment[k]) return list?.[k ? list.length - 1 : 0] ? none : { base: -mine.base, camber: -mine.camber };
      const its = at.get(n) ?? none;
      return { base: its.base - mine.base, camber: its.camber - mine.camber };
    });
    /** How much is missing to the ground, and what leads up to that. */
    const missing = stations.map((s, k) => {
      const move = eased[k];
      const low = groundLimit(s);
      rest.forEach((more, end) => {
        const away = end ? length - s.at : s.at;
        const size = sizeOf(more);
        const share = size && Math.max(0, 1 - away / Math.min(length, Math.max(size / EASE, 1)));
        move.base += more.base * share;
        move.camber += more.camber * share;
      });
      s.base += move.base;
      s.camber += move.camber;
      return (k === 0 && abutment[0]) || (k === stations.length - 1 && abutment[1]) ? 0 : Math.max(0, low - s.base - s.camber);
    });
    if (!missing.some(Boolean)) return;
    const lift = [...missing];
    const lead = (k: number, from: number) => {
      const { at: here } = stations[k];
      const most = lift[from] - Math.abs(here - stations[from].at) * EASE;
      lift[k] = Math.max(lift[k], Math.min(most, Math.min(here, length - here) * EASE));
    };
    for (let k = 1; k < lift.length; k++) lead(k, k - 1);
    for (let k = lift.length - 2; k >= 0; k--) lead(k, k + 1);
    stations.forEach((s, k) => (s.base += lift[k]));
  });
}

/** Keeps the moves along a way from changing by more than EASE: the middle between the least and the most they may be then. */
function soften(stations: Station[], moves: Move[], key: "base" | "camber") {
  const low = moves.map((move) => move[key]);
  const high = [...low];
  const reach = (k: number, from: number) => {
    const most = Math.abs(stations[k].at - stations[from].at) * EASE;
    low[k] = Math.max(low[k], low[from] - most);
    high[k] = Math.min(high[k], high[from] + most);
  };
  for (let k = 1; k < low.length; k++) reach(k, k - 1);
  for (let k = low.length - 2; k >= 0; k--) reach(k, k + 1);
  moves.forEach((move, k) => (move[key] = (low[k] + high[k]) / 2));
}

/** The deck goes no lower than this: not into the ground, unless it was there. */
const groundLimit = (s: Station) => Math.min(s.base + s.camber, s.ground + ABOVE_GROUND_M);

/** Moves the deck, but not into the ground. */
function shift(s: Station, move: Move) {
  const low = groundLimit(s);
  s.base += move.base;
  s.camber += move.camber;
  s.base += Math.max(0, low - s.base - s.camber);
}
