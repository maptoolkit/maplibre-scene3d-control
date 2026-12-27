import { distance, Grid, lengthOf } from "./network";
import { BRIDGE_PROFILES, type BridgePiece, type Point } from "./types";

/** Ways that share a point of the data are this close (m) in the tiles, which round it. */
export const SAME_M = 0.3;
/** A path between two flights of stairs is a landing up to this length (m), beyond that a deck of its own. */
const LANDING_M = 6;
/** A path this short (m) between the ground and the first flight is part of the stairs, and one at the side of a deck may lead into a building. */
export const FOOT_M = 3;
/** Steps rise by at most this per m, and up to the clearance over flat ground. */
export const STEPS_GRADE = 0.5;
/** ... a path by no more than this, for want of stairs. */
export const PATH_GRADE = 0.25;
/** Stairs in the terrain or where little room is left can be as steep as this. */
export const STEEPEST_STEPS = 0.8;
/** The top of a bridge is at least this much (m) higher than where its stairs begin. */
const LEAST_RISE_M = 0.4;

const isWalked = ({ kind }: BridgePiece) => kind === "path" || kind === "steps";

/** Numbers the ends of the paths and steps: those that share a point get the same number. */
function joints(pieces: BridgePiece[]): { ends: [number, number][]; at: number[][] } {
  const known = new Grid<{ p: Point; n: number }>(SAME_M);
  const at: number[][] = [];
  const numberOf = (p: Point) => {
    const found = known.near(...p).find((k) => distance(k.p, p) < SAME_M);
    if (found) return found.n;
    known.add(...p, { p, n: at.length });
    return at.push([]) - 1;
  };
  const ends = pieces.map(({ points }, i): [number, number] => {
    const own: [number, number] = [numberOf(points[0]), numberOf(points[points.length - 1])];
    // A scrap that begins where it ends joins nothing.
    if (own[0] !== own[1]) for (const n of own) at[n].push(i);
    return own;
  });
  return { ends, at };
}

const reversed = (piece: BridgePiece): BridgePiece => ({
  ...piece,
  points: [...piece.points].reverse(),
  open: piece.open && [piece.open[1], piece.open[0]],
  meets: piece.meets && [piece.meets[1], piece.meets[0]],
});

/** Several flights with their landings, one behind the other, as one piece. */
function flight(run: BridgePiece[]): BridgePiece {
  const [first, last] = [run[0], run[run.length - 1]];
  return {
    ...run.find(({ kind }) => kind === "steps")!,
    points: run.flatMap(({ points }, i) => (i ? points.slice(1) : points)),
    layer: Math.max(...run.map(({ layer }) => layer ?? 0)),
    landings: run.flatMap(({ kind, points }) => (kind === "path" ? [points] : [])),
    open: [!!first.open?.[0], !!last.open?.[1]],
    meets: (first.meets || last.meets) && [first.meets?.[0], last.meets?.[1]],
  };
}

/** What leads from one point to another, and how much (m) one can get up on it. */
export interface Climb {
  to: number;
  up: number;
}

/** How high (m) one gets at most to each point from those in `ground` and their heights; Infinity where no way leads up. */
export function reachable(ways: Climb[][], ground: Iterable<[n: number, height: number]>): number[] {
  const heights = ways.map(() => Infinity);
  let queue = new Set<number>();
  for (const [n, height] of ground) {
    heights[n] = height;
    queue.add(n);
  }
  while (queue.size) {
    const next = new Set<number>();
    for (const n of queue)
      for (const { to, up } of ways[n]) {
        if (heights[n] + up >= heights[to]) continue;
        heights[to] = heights[n] + up;
        next.add(to);
      }
    queue = next;
  }
  return heights;
}

/**
 * Stairs come as many ways: a flight, a landing, the next flight, each often shorter than what counts as one point
 * elsewhere. Joins those between the ground and the top to one flight that knows its landings.
 */
export function joinFlights(pieces: BridgePiece[]): BridgePiece[] {
  if (!pieces.some(({ kind }) => kind === "steps")) return pieces;
  const walked = pieces.filter(isWalked);
  const { ends, at } = joints(walked);
  const isOpen = (i: number, n: number) => ends[i].some((m, k) => m === n && (walked[i].open?.[k] || walked[i].meets?.[k] !== undefined));
  const isGround = at.map((own, n) => own.length === 1 && !isOpen(own[0], n));
  const heights = reachable(
    at.map((own, n) =>
      own.map((i) => ({ to: ends[i][+(ends[i][0] === n)], up: lengthOf(walked[i].points) * (walked[i].kind === "steps" ? STEPS_GRADE : PATH_GRADE) })),
    ),
    at.flatMap((_, n): [number, number][] => (isGround[n] ? [[n, 0]] : [])),
  );
  /** The one way that goes on from `i` at `n`. */
  const next = (i: number, n: number) => (at[n].length === 2 && at[n].includes(i) && !at[n].some((j) => isOpen(j, n)) ? at[n].find((j) => j !== i) : undefined);
  const used = new Set<number>();
  const out = pieces.filter((piece) => !isWalked(piece));

  walked.forEach((_, start) => {
    if (used.has(start)) return;
    // To one end of the chain, then along it to the other.
    let [i, n] = [start, ends[start][0]];
    for (let j = next(i, n); j !== undefined && j !== start; j = next(i, n)) [i, n] = [j, ends[j][+(ends[j][0] === n)]];
    const nodes = [n];
    const chain: BridgePiece[] = [];
    for (let j: number | undefined = i; j !== undefined && !used.has(j); j = next(j, n)) {
      used.add(j);
      const forward = ends[j][0] === n;
      chain.push(forward ? walked[j] : reversed(walked[j]));
      nodes.push((n = ends[j][+forward]));
    }
    out.push(
      ...joinChain(
        chain,
        nodes.map((n) => heights[n]),
        [isGround[nodes[0]], isGround[n]],
      ),
    );
  });
  return out;
}

/** `heights`: how high one gets at the ends of each piece. `onGround`: whether the start / the end of the chain stands on the ground. */
function joinChain(chain: BridgePiece[], heights: number[], onGround: [boolean, boolean]): BridgePiece[] {
  const isSteps = chain.map(({ kind }) => kind === "steps");
  if (chain.length < 2 || !isSteps.includes(true)) return chain;
  const isDeck = chain.map(({ points }, i) => !isSteps[i] && lengthOf(points) > LANDING_M);
  // At a junction or where the view ends the path belongs to what goes on there.
  if (!onGround[0]) for (let i = 0; !isSteps[i]; i++) isDeck[i] = true;
  if (!onGround[1]) for (let i = chain.length - 1; !isSteps[i]; i--) isDeck[i] = true;
  // A longer one at the foot goes over into the ground like any bridge.
  for (const i of [0, chain.length - 1]) if (!isSteps[i] && lengthOf(chain[i].points) > FOOT_M) isDeck[i] = true;
  const out: BridgePiece[] = [];
  /** The pieces from `from` up to `to` as one flight, or two if one of the landings is the top. */
  const close = (from: number, to: number) => {
    const run = chain.slice(from, to);
    if (run.length < 2 || !isSteps.slice(from, to).includes(true)) return out.push(...run);
    const height = (i: number) => Math.min(heights[i], heights[i + 1], BRIDGE_PROFILES.path.clearance);
    let top: number | undefined;
    for (let i = from + 1; i < to - 1; i++)
      if (!isSteps[i] && height(i) > (top === undefined ? Math.max(heights[from], heights[to]) + LEAST_RISE_M : height(top))) top = i;
    if (top === undefined) return out.push(flight(run));
    close(from, top);
    out.push(chain[top]);
    close(top + 1, to);
  };
  let from = 0;
  chain.forEach((piece, i) => {
    if (!isDeck[i]) return;
    close(from, i);
    out.push(piece);
    from = i + 1;
  });
  close(from, chain.length);
  return out;
}
