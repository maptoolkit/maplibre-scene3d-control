import { cutter } from "../groundLines";
import { closest, familyOf, Grid, SNAP_M, type Bridge, type Station } from "./network";
import { BRIDGE_PROFILES, type BridgePiece, type Ground, type Point } from "./types";

/** A platform belongs to a track that runs along it up to this far (m) from its axis. */
const REACH_M = 15;
/** ... in its direction (cosine). */
const ALONG = 0.95;
/** Lower than this (m) above the ground a platform stays on it, as in any station. */
const RAISED_M = 2.5;
/** Steeper than this (m per m) it is none: beside it, one track ends and another begins. */
const STEEPEST = 0.05;
const STATION_M = 8;

/** Platforms on a bridge get the height of the track beside them all along, or stay on the ground: undefined. */
export function platformsBeside(pieces: BridgePiece[], bridges: Bridge[], ground: Ground): { piece: BridgePiece; bridge: Bridge }[] {
  if (!pieces.length) return [];
  const tracks = new Grid<{ bridge: Bridge; a: Station; b: Station }>(REACH_M);
  for (const bridge of bridges)
    if (familyOf(bridge.kind) === "track")
      bridge.stations.forEach((b, i) => {
        const a = bridge.stations[i - 1];
        if (a) tracks.add((a.x + b.x) / 2, (a.y + b.y) / 2, { bridge, a, b });
      });
  return joined(pieces).flatMap((piece) => {
    const bridge = platform(piece, tracks, ground);
    return bridge ? [{ piece, bridge }] : [];
  });
}

/** One line of what tile edges cut: they overlap there, and two decks would take each other for neighbours. */
function joined(pieces: BridgePiece[]): BridgePiece[] {
  const known: Point[][] = [];
  const lines: BridgePiece[] = [];
  const isEnd = (p: Point, q: Point) => Math.hypot(p[0] - q[0], p[1] - q[1]) < SNAP_M;
  for (const piece of pieces)
    for (let points of cutter(known)(piece.points).rest) {
      known.push(points);
      for (let i = lines.length - 1; i >= 0; i--) {
        const other = lines[i].points;
        const isAfter = isEnd(other[other.length - 1], points[0]);
        if (lines[i].layer !== piece.layer || (!isAfter && !isEnd(points[points.length - 1], other[0]))) continue;
        points = isAfter ? [...other, ...points.slice(1)] : [...points, ...other.slice(1)];
        lines.splice(i, 1);
      }
      lines.push({ ...piece, points });
    }
  return lines;
}

function platform({ points, layer = 0 }: BridgePiece, tracks: Grid<{ bridge: Bridge; a: Station; b: Station }>, ground: Ground): Bridge | undefined {
  const stations: Station[] = [];
  let length = 0;
  for (let i = 0; i < points.length; i++) {
    const [p, q] = [points[Math.max(0, i - 1)], points[Math.max(1, i)]];
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const n = i ? Math.ceil(d / STATION_M) : 1;
    for (let k = i ? 1 : 0; k <= (i ? n : 0); k++) {
      const [x, y]: Point = [p[0] + ((q[0] - p[0]) * k) / n, p[1] + ((q[1] - p[1]) * k) / n];
      let least = REACH_M;
      let beside: { base: number; camber: number; host: Bridge } | undefined;
      for (const { bridge, a, b } of tracks.near(x, y)) {
        const [dx, dy] = [b.x - a.x, b.y - a.y];
        if (Math.abs(dx * (q[0] - p[0]) + dy * (q[1] - p[1])) < ALONG * d * Math.hypot(dx, dy)) continue;
        const near = closest([x, y], [a.x, a.y], [b.x, b.y]);
        if (near.d >= least) continue;
        least = near.d;
        beside = { base: a.base + (b.base - a.base) * near.t, camber: a.camber + (b.camber - a.camber) * near.t, host: bridge };
      }
      const at = length + (d * k) / n;
      const under = ground(x, y);
      if (under === undefined || !beside || beside.base + beside.camber - under < RAISED_M) return undefined;
      const last = stations[stations.length - 1];
      if (last && Math.abs(beside.base + beside.camber - last.base - last.camber) > STEEPEST * Math.max(at - last.at, 1)) return undefined;
      stations.push({ x, y, at, ground: under, layer, ...beside });
    }
    if (i) length += d;
  }
  return {
    kind: "path",
    ramp: false,
    width: BRIDGE_PROFILES.path.width,
    length,
    stations,
    carried: true,
    abutment: [false, false],
    open: [false, false],
    approach: [0, 0],
    settled: false,
    assumed: false,
  };
}
