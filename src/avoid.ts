import type { FilterSpecification } from "maplibre-gl";
import { RAMP_WIDTH, ROAD_WIDTHS } from "./bridges/types";

/** What scattered models keep clear of: the `avoid` option of maplibre-3d-layers' `GltfLayer`. */
export interface Scene3dAvoid {
  "source-layer": string;
  filter?: FilterSpecification;
  /** Width of line features in metres, a number or an expression. */
  width?: unknown;
  /** Metres kept clear beyond it, or beyond the outline of a polygon. */
  margin?: number;
}

/** Widths (m) of what trees keep clear of and {@link ROAD_WIDTHS} does not name; a path is wide enough for its trail. */
const WIDTHS = { ...ROAD_WIDTHS, track: 3, raceway: 6, aeroway: 20, path: 2, steps: 2, via_ferrata: 1 };

/**
 * Roads, railways, paths and buildings of the Maptoolkit tiles. Lines only: trees do stand on the squares, which are
 * polygons in the same source layer.
 */
export const DEFAULT_AVOID: Scene3dAvoid[] = [
  {
    "source-layer": "road",
    filter: [
      "all",
      ["==", ["geometry-type"], "LineString"],
      ["!=", ["get", "crossing"], "tunnel"],
      ["!", ["has", "indoor"]],
      ["in", ["get", "type"], ["literal", Object.keys(WIDTHS)]],
    ],
    width: ["case", ["==", ["get", "ramp"], 1], RAMP_WIDTH, ["match", ["get", "type"], ...Object.entries(WIDTHS).flat(), 0]],
  },
  { "source-layer": "building" },
];
