import type { FilterSpecification } from "maplibre-gl";
import type { Look } from "../styleLines";
import { BRIDGE_PROFILES, ofKinds, type BridgeKind, type Point } from "../bridges/types";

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
  track: 4.5,
  railway: 6.5,
  light_rail: 5.5,
  tram: 5,
  path: 3.2,
} as const satisfies Partial<Record<BridgeKind, number>>;

/** The kinds of bridge that can be a tunnel. Service roads are not among them: most of theirs are the lanes of a car park. */
export type TunnelKind = keyof typeof PORTAL_HEIGHTS;
export const TUNNEL_KINDS = Object.keys(PORTAL_HEIGHTS) as TunnelKind[];
/** Without the subways for pedestrians: in a city they are many and short. */
export const DEFAULT_TUNNELS = TUNNEL_KINDS.filter((kind) => kind !== "path");
export const widthOf = ({ kind, ramp }: { kind: TunnelKind; ramp: boolean }): number => {
  const profile: { width: number; ramp?: { width: number } } = BRIDGE_PROFILES[kind];
  return (ramp && profile.ramp?.width) || profile.width;
};

/**
 * The tunnels of these kinds in tiles from `tileZoom` on; the layer builds them and the style's lines leave them out. The
 * passage through the tower of a landmark (`landmark` = 1) is none.
 */
export const tunnelFilter = (kinds: readonly TunnelKind[], tileZoom: number) =>
  ["all", [">=", ["zoom"], tileZoom], ["==", ["get", "crossing"], "tunnel"], ["!=", ["get", "landmark"], 1], ofKinds(kinds)] as unknown as FilterSpecification;

/** `tunnels_3d.colors`: CSS colours. */
export const TUNNEL_COLORS: Record<TunnelPart, string> = {
  portal: "#e4e2dc",
  mouth: "#5d6170",
};

/** A tunnel line as one tile holds it. */
export interface TunnelPiece extends Look {
  points: Point[];
  kind: TunnelKind;
  ramp: boolean;
  /** The OSM `layer`, below 0: how deep it lies among others. */
  layer: number;
  open?: [start: boolean, end: boolean];
  missing?: string;
}
