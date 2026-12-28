import { ABOVE_DECK_M, DENSEST_ZOOM, halvings, ICON_REACH_M } from "../bridges/labels";
import type { Point } from "../bridges/types";
import type { LiftedPoint } from "./onDecks";

/** A piece of a line on a deck with a symbol in its middle. */
export interface DeckSymbol {
  points: Point[];
  /** Height (m) of the symbol above the sea, as the map exaggerates it. */
  height: number;
  /** The zoom from which on there is room for it. */
  zoom: number;
}

/**
 * Where the symbols go that a layer puts along a line, on a stretch of it on a deck: in its middle and at every step to
 * both sides, the more the closer the map, and away from the ends, where the next symbol lies on the ground.
 * `step` is the distance (m) at the zoom where they are closest; `long` symbols are written along the line.
 */
export function symbolsOn(stretch: LiftedPoint[], step: number, exaggeration: number, long: boolean): DeckSymbol[] {
  const [start, end] = [stretch[0].at, stretch[stretch.length - 1].at];
  const pointAt = (at: number) => {
    let i = 1;
    while (i < stretch.length - 1 && stretch[i].at < at) i++;
    const [a, b] = [stretch[i - 1], stretch[i]];
    const t = (at - a.at) / (b.at - a.at || 1);
    const mix = (x: number, y: number) => x + (y - x) * t;
    return { p: [mix(a.x, b.x), mix(a.y, b.y)] as Point, height: mix(a.base, b.base) * exaggeration + mix(a.offset, b.offset) };
  };
  const out: DeckSymbol[] = [];
  const middle = (start + end) / 2;
  const most = Math.floor((end - middle) / step);
  for (let k = -most; k <= most; k++) {
    const at = middle + k * step;
    const room = Math.min(at - start, end - at);
    if (room < 1) continue;
    // A quarter of the distance they have at that zoom.
    const roomy = Math.ceil(DENSEST_ZOOM - Math.log2((4 * room) / step));
    const zoom = Math.max(0, roomy, k ? DENSEST_ZOOM - halvings(Math.abs(k)) : 0);
    const reach = Math.min(room, long ? Math.max(ICON_REACH_M, step * 2 ** (DENSEST_ZOOM - zoom - 1)) : ICON_REACH_M);
    const [from, to] = [at - reach, at + reach];
    out.push({
      points: [pointAt(from).p, ...stretch.filter((s) => s.at > from + 0.5 && s.at < to - 0.5).map(({ x, y }): Point => [x, y]), pointAt(to).p],
      height: Math.round((pointAt(at).height + ABOVE_DECK_M) * 10) / 10,
      zoom,
    });
  }
  return out;
}
