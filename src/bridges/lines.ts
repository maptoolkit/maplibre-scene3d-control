import type { Steps } from "../mesh";
import type { Look } from "../styleLines";
import { joinCoarse } from "../tunnels/coarse";
import { tunnelSteps } from "../tunnels/tunnels";
import type { TunnelKind, TunnelPiece } from "../tunnels/types";
import type { BridgeKind, BridgePiece, Ground, Point } from "./types";

/** A bridge that is only the style's lines at their height. */
export interface BridgeLine {
  kind: BridgeKind;
  ramp: boolean;
  /** With the height of the line, and of the terrain below. */
  stations: { x: number; y: number; at: number; base: number; ground: number }[];
  looks: (Look & { points: Point[] })[];
  open: [start: boolean, end: boolean];
}

/**
 * The bridges of coarse tiles, of which nothing but the height can be seen: from the ground at one end straight to that at
 * the other, and higher where the terrain comes too close. That is a tunnel upside down.
 * `known`: the height of an end that lies elsewhere, out of view or at a deck.
 */
export function* bridgeLineSteps(
  pieces: BridgePiece[],
  ground: Ground,
  known: (kind: BridgeKind, x: number, y: number) => number | undefined,
  tileM: (zoom: number) => number,
): Steps<BridgeLine[]> {
  const turned: TunnelPiece[] = pieces.map(({ points, kind, ramp = false, properties = {}, tileZoom = 0, open, cut }) => ({
    points,
    // All kinds of tunnels are bridges, too, and nothing here depends on the few that are not.
    kind: kind as TunnelKind,
    ramp,
    layer: -1,
    properties,
    tileZoom,
    open,
    cut,
  }));
  const down = (h: number | undefined) => (h === undefined ? undefined : -h);
  const joined = yield* joinCoarse(turned, () => true, tileM);
  yield;
  const lines = yield* tunnelSteps(
    joined,
    (x, y) => down(ground(x, y)),
    (kind, x, y) => down(known(kind, x, y)),
    [],
    undefined,
    [],
    true,
  );
  yield;
  for (const { stations } of lines)
    for (const s of stations) {
      s.base = -s.base;
      s.ground = -s.ground;
    }
  return lines;
}
