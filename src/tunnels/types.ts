import type { FilterSpecification } from "maplibre-gl";
import { BRIDGE_PROFILES, ofKinds, type BridgeKind, type Point } from "../bridges/types";

/** The parts of a tunnel that carry a colour of their own: the portal, its dark mouth, and the line under the ground by what runs in it. */
export type TunnelPart = "portal" | "mouth" | "motorway" | "road" | "rail" | "path";

/** What a kind of tunnel looks like: the clear height (m) of its portal and the colour of its line. */
const RAIL = { height: 6.5, part: "rail" } as const;
const ROAD = { height: 5.5, part: "road" } as const;
export const TUNNEL_PROFILES = {
  motorway: { height: 6, part: "motorway" },
  trunk: { height: 6, part: "motorway" },
  primary: { height: 5.5, part: "motorway" },
  secondary: ROAD,
  tertiary: ROAD,
  minor: ROAD,
  track: { ...ROAD, height: 4.5 },
  railway: RAIL,
  light_rail: { ...RAIL, height: 5.5 },
  tram: { ...RAIL, height: 5 },
  path: { height: 3.2, part: "path" },
} as const satisfies Partial<Record<BridgeKind, { height: number; part: TunnelPart }>>;

/** The kinds of bridge that can be a tunnel. Service roads are not among them: most of theirs are the lanes of a car park. */
export type TunnelKind = keyof typeof TUNNEL_PROFILES;
export const TUNNEL_KINDS = Object.keys(TUNNEL_PROFILES) as TunnelKind[];
/** Without the subways for pedestrians: in a city they are many and short. */
export const DEFAULT_TUNNELS = TUNNEL_KINDS.filter((kind) => kind !== "path");
export const widthOf = ({ kind, ramp }: { kind: TunnelKind; ramp: boolean }): number => {
  const profile: { width: number; ramp?: { width: number } } = BRIDGE_PROFILES[kind];
  return (ramp && profile.ramp?.width) || profile.width;
};

/** The tunnels of these kinds in tiles from `tileZoom` on; the layer builds them and the style's lines leave them out. */
export const tunnelFilter = (kinds: readonly TunnelKind[], tileZoom: number) =>
  ["all", [">=", ["zoom"], tileZoom], ["==", ["get", "crossing"], "tunnel"], ofKinds(kinds)] as unknown as FilterSpecification;

/** `tunnels_3d.colors`: CSS colours; the lines are darker than the roads on the ground, they shine through it. */
export const TUNNEL_COLORS: Record<TunnelPart, string> = {
  portal: "#e4e2dc",
  mouth: "#5d6170",
  motorway: "hsl(225, 40%, 55%)",
  road: "hsl(225, 18%, 55%)",
  rail: "hsl(45, 45%, 40%)",
  path: "hsl(225, 12%, 55%)",
};

/** A tunnel line as one tile holds it. */
export interface TunnelPiece {
  points: Point[];
  kind: TunnelKind;
  ramp: boolean;
  /** The OSM `layer`, below 0: how deep it lies among others. */
  layer: number;
  open?: [start: boolean, end: boolean];
  missing?: string;
}
