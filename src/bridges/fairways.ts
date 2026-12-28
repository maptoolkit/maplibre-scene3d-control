import type { Point } from "./types";

/** Narrower water (m) carries no ships that a bridge would make room for; from the wider one on it gets all the room. */
export const NARROW_M = 80;
const WIDE_M = 160;
/** The deck above such water (m): what the profiles give any bridge, and what real ones have over the Danube: 8 m for the ships and some 3 m of girder. */
const LEAST_M = 5;
const ROOM_M = 11;
/** Ships keep off the banks by this much (m), or by this share of the water. */
const BANK_M = 40;
const BANK_SHARE = 0.25;
/** Distance (m) between two looks at the water beyond the end of a line. */
const STEP_M = 16;

/** A point of a deck and how far along it is. */
export interface DeckPoint {
  x: number;
  y: number;
  at: number;
}

/**
 * How high (m) above the water a deck has to be at each of its points for ships to pass below, 0 where none do; undefined
 * if that is so everywhere. It depends only on the water around the point, not on the length or the kind of the bridge:
 * decks side by side get the same, and so does a deck of which only a part has loaded. `water` tells whether a point lies
 * in water with ships, `open` at which ends the line goes on where nothing has loaded: the water does as well, then.
 */
export function shipRoom(deck: DeckPoint[], open: readonly [boolean, boolean], water: (p: Point) => boolean): number[] | undefined {
  const last = deck.length - 1;
  if (last < 1) return undefined;
  // A look now and then is enough to find water this wide: most bridges are over none.
  let looked = -Infinity;
  const near = deck.some(({ x, y, at }, i) => {
    if (i < last && at - looked < NARROW_M / 2) return false;
    looked = at;
    return water([x, y]);
  });
  if (!near) return undefined;
  const wet = deck.map(({ x, y }) => water([x, y]));
  let found: number[] | undefined;
  /** How far the water goes on straight ahead beyond an end. */
  const beyond = (end: 0 | 1) => {
    if (open[end]) return Infinity;
    const [a, b] = end ? [deck[last - 1], deck[last]] : [deck[1], deck[0]];
    const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    let far = 0;
    while (far < WIDE_M && water([b.x + ((b.x - a.x) / d) * (far + STEP_M), b.y + ((b.y - a.y) / d) * (far + STEP_M)])) far += STEP_M;
    return far;
  };
  for (let from = 0; from <= last; from++) {
    if (!wet[from]) continue;
    let to = from;
    while (to < last && wet[to + 1]) to++;
    const [before, after] = [from === 0 ? beyond(0) : 0, to === last ? beyond(1) : 0];
    const width = before + deck[to].at - deck[from].at + after;
    if (width > NARROW_M) {
      const height = LEAST_M + (ROOM_M - LEAST_M) * Math.min(1, (width - NARROW_M) / (WIDE_M - NARROW_M));
      const bank = Math.min(BANK_M, width * BANK_SHARE);
      found ??= deck.map(() => 0);
      for (let i = from; i <= to; i++) {
        if (before + deck[i].at - deck[from].at < bank || deck[to].at - deck[i].at + after < bank) continue;
        found[i] = height;
      }
    }
    from = to;
  }
  return found;
}
