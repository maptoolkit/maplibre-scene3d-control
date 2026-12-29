import type { FilterSpecification } from "maplibre-gl";
import type { Piece } from "../MeshLayer";
import type { Look } from "../styleLines";

/** The parts of a lift that carry a colour of their own. */
export type LiftPart = "pylon" | "rope" | "cabin" | "window" | "chair";

/** What hangs on the rope. */
export type Carrier = "cabin" | "chair" | "bar" | "crate";

/** What a kind of lift looks like. Lengths in metres. */
export interface LiftProfile {
  /** Height of the ropes on a pylon and at the stations. */
  height: number;
  station: number;
  /** The ropes stay this far above the ground between two pylons, where the terrain allows. */
  clearance: number;
  /** Distance between two pylons: the nearest and the farthest. */
  span: { min: number; max: number };
  /** How far the ropes hang down in the middle, as a share of the span. */
  sag: number;
  /** Between the rope up and the rope down. 0: one rope. */
  gauge: number;
  /** Thickness of a pylon at its foot. */
  pylon: number;
  /** What hangs on the ropes, in turn. */
  carriers: readonly Carrier[];
  /** Distance between two carriers on a rope; undefined: two on the whole lift, passing each other. */
  every?: number;
  /** Size of a cabin: along the rope, across, high. */
  cabin?: readonly [number, number, number];
}

const DRAG: LiftProfile = {
  height: 7,
  station: 4,
  clearance: 4,
  span: { min: 30, max: 90 },
  sag: 0.015,
  gauge: 2,
  pylon: 0.5,
  carriers: ["bar"],
  every: 40,
};

/** The profile per `subtype` of `aerialway` in the tiles. */
export const LIFT_PROFILES = {
  cable_car: {
    height: 30,
    station: 8,
    clearance: 15,
    span: { min: 200, max: 1500 },
    sag: 0.03,
    gauge: 9,
    pylon: 4,
    carriers: ["cabin"],
    cabin: [6, 3, 3],
  },
  gondola: {
    height: 15,
    station: 5,
    clearance: 7,
    span: { min: 60, max: 250 },
    sag: 0.025,
    gauge: 5.5,
    pylon: 1.4,
    carriers: ["cabin"],
    every: 90,
    cabin: [2.6, 2, 2.2],
  },
  mixed_lift: {
    height: 13,
    station: 5,
    clearance: 6.5,
    span: { min: 50, max: 180 },
    sag: 0.02,
    gauge: 5.5,
    pylon: 1.2,
    carriers: ["cabin", "chair", "chair"],
    every: 45,
    cabin: [2.4, 2, 2.2],
  },
  chair_lift: {
    height: 10,
    station: 4.5,
    clearance: 5.5,
    span: { min: 40, max: 130 },
    sag: 0.02,
    gauge: 5,
    pylon: 1,
    carriers: ["chair"],
    every: 40,
  },
  goods: {
    height: 9,
    station: 3.5,
    clearance: 5,
    span: { min: 60, max: 600 },
    sag: 0.03,
    gauge: 0,
    pylon: 0.7,
    carriers: ["crate"],
    cabin: [1.8, 1.2, 1],
  },
  drag_lift: DRAG,
  "t-bar": DRAG,
  platter: DRAG,
  "j-bar": DRAG,
} as const satisfies Record<string, LiftProfile>;

export type LiftKind = keyof typeof LIFT_PROFILES;

/** Without `types`: the drag lifts are part of the pistes, which the styles only show in winter. */
export const DEFAULT_LIFTS: readonly LiftKind[] = ["cable_car", "gondola", "mixed_lift", "chair_lift", "goods"];

/** `lifts_3d.colors`: CSS colours, the ropes and pylons as the styles draw the lines. */
export const LIFT_COLORS: Record<LiftPart, string> = {
  pylon: "hsl(225, 5%, 62%)",
  rope: "hsl(225, 5%, 45%)",
  cabin: "hsl(225, 6%, 42%)",
  window: "hsl(210, 12%, 84%)",
  chair: "hsl(225, 10%, 38%)",
};

/** The lifts of these kinds; the layer builds them and the style's lines leave them out. */
export function liftFilter(kinds: readonly LiftKind[]): FilterSpecification {
  return ["all", ["==", ["get", "type"], "aerialway"], ["in", ["get", "subtype"], ["literal", kinds]]] as unknown as FilterSpecification;
}

/** A line of a lift as one tile holds it. */
export interface LiftPiece extends Piece, Look {
  kind: LiftKind;
  /** Only in a coarser tile, from where a lift is no more than a line: how far off (m) the tile's points are. */
  coarse?: number;
}
