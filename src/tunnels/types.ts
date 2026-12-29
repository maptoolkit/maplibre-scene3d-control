import type { FilterSpecification } from "maplibre-gl";
import type { Look } from "../styleLines";
import { BRIDGE_PROFILES, kindOf, longKinds, ofKinds, type BridgeKind, type Point } from "../bridges/types";

/** The parts of a tunnel that carry a colour of their own: the portal and its dark mouth. */
export type TunnelPart = "portal" | "mouth";

/** The clear height (m) of a kind's portal. */
export const PORTAL_HEIGHTS = {
  motorway: 6,
  trunk: 6,
  primary: 5.5,
  secondary: 5.5,
  tertiary: 5.5,
  minor: 5.5,
  service: 4.5,
  track: 4.5,
  railway: 6.5,
  light_rail: 5.5,
  tram: 5,
  path: 3.2,
  steps: 3.2,
} as const satisfies Partial<Record<BridgeKind, number>>;

/** The kinds of bridge that can be a tunnel. */
export type TunnelKind = keyof typeof PORTAL_HEIGHTS;
export const TUNNEL_KINDS = Object.keys(PORTAL_HEIGHTS) as TunnelKind[];
export const widthOf = ({ kind, ramp }: { kind: TunnelKind; ramp: boolean }): number => {
  const profile: { width: number; ramp?: { width: number } } = BRIDGE_PROFILES[kind];
  return (ramp && profile.ramp?.width) || profile.width;
};

/**
 * Kinds that run through the ground only where the terrain shows a rise above them. In a city nearly all of their tunnels
 * are short passages under level streets, through buildings and in stations: hundreds in a view, with nothing to run through.
 */
export const COVERED_KINDS: readonly TunnelKind[] = ["service", "path", "steps"];
export const isCoveredKind = (kind: TunnelKind) => COVERED_KINDS.includes(kind);

/**
 * The tunnels of these kinds in tiles from `tileZoom` on, with `far` the long ones in all tiles. The passage through the
 * tower of a landmark (`landmark` = 1) is none.
 */
export function tunnelFilter(kinds: readonly TunnelKind[], tileZoom: number, far: boolean): FilterSpecification {
  const long = far ? longKinds(kinds) : [];
  const from = [">=", ["zoom"], tileZoom];
  return [
    "all",
    long.length ? ["any", from, ofKinds(long)] : from,
    ["==", ["get", "crossing"], "tunnel"],
    ["!=", ["get", "landmark"], 1],
    ofKinds(kinds),
  ] as unknown as FilterSpecification;
}

/** The kind of a tunnel to build. Not what is inside a building or a station: its corridors and the lanes of a car park. */
export function tunnelKindOf(properties: Record<string, unknown> | null, kinds: readonly TunnelKind[]): TunnelKind | undefined {
  if (properties?.landmark === 1) return undefined;
  const kind = kindOf(properties, kinds) as TunnelKind | undefined;
  return kind && isCoveredKind(kind) && (properties?.indoor !== undefined || properties?.service === "parking_aisle") ? undefined : kind;
}

/** `tunnels_3d.colors`: CSS colours. */
export const TUNNEL_COLORS: Record<TunnelPart, string> = {
  portal: "#e4e2dc",
  mouth: "#5d6170",
};

/** A place where tunnels end. */
export interface TunnelNode {
  /** There is a gap before the next one begins: that is as deep, but another line. */
  apart?: boolean;
}

/** A tunnel line as one tile holds it. */
export interface TunnelPiece extends Look {
  points: Point[];
  kind: TunnelKind;
  ramp: boolean;
  /** The OSM `layer`, below 0: how deep it lies among others. */
  layer: number;
  open?: [start: boolean, end: boolean];
  /** Whether the start / the end was cut at the edge of a tile. */
  cut?: [start: boolean, end: boolean];
  missing?: string;
  /** The place of the start / the end, the same for all that end there; without it the coordinates tell. See `joinCoarse`. */
  nodes?: [start: TunnelNode | undefined, end: TunnelNode | undefined];
}
