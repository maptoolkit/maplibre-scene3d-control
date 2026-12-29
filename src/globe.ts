import type { CustomRenderMethodInput } from "maplibre-gl";
import type { MercatorCoordinate } from "./mercator";

/** How to draw on a globe what is in metres around a point: MapLibre turns the flat map into one between two zooms. */
export interface Globe {
  /** Of MapLibre's globe, a sphere of radius 1. */
  matrix: Float32Array;
  /** The point in mercator, how long a metre is there, and the cosine of its latitude. */
  origin: [number, number, number, number];
  /** Above 0 is what lies on this side of the horizon. */
  horizon: [number, number, number, number];
  /** How much of a globe the map is, up to 1. */
  transition: number;
}
export interface View {
  /** Of metres on the flat map. */
  matrix: Float32Array;
  /** Only where the map is not flat. */
  globe?: Globe;
}

type Projection = Pick<CustomRenderMethodInput["defaultProjectionData"], "mainMatrix" | "fallbackMatrix" | "clippingPlane" | "projectionTransition">;

/** The map's matrix times the step from metres around an origin to mercator; in doubles, a float would jitter. */
export function matrixAround(origin: MercatorCoordinate, m: ArrayLike<number>): Float32Array {
  const { x, y } = origin;
  const s = origin.meterInMercatorCoordinateUnits();
  const out = new Float32Array(16);
  for (let i = 0; i < 4; i++) {
    out[i] = m[i] * s;
    out[4 + i] = -m[4 + i] * s;
    out[8 + i] = m[8 + i] * s;
    out[12 + i] = m[i] * x + m[4 + i] * y + m[12 + i];
  }
  return out;
}

/** How the map shows metres around a point. */
export function viewAround(origin: MercatorCoordinate, { mainMatrix, fallbackMatrix, clippingPlane, projectionTransition }: Projection): View {
  if (!(projectionTransition > 0)) return { matrix: matrixAround(origin, mainMatrix as unknown as ArrayLike<number>) };
  return {
    matrix: matrixAround(origin, fallbackMatrix as unknown as ArrayLike<number>),
    globe: {
      matrix: new Float32Array(mainMatrix as unknown as ArrayLike<number>),
      origin: [origin.x, origin.y, origin.meterInMercatorCoordinateUnits(), Math.cos((origin.toLngLat().lat * Math.PI) / 180)],
      horizon: clippingPlane,
      transition: projectionTransition,
    },
  };
}

/**
 * For a vertex shader with `u_matrix`: `project` as the matrix does, or on the globe as MapLibre draws the terrain there.
 * That is word for word the arithmetic of its shader (`projectToSphere`, `interpolateProjectionFor3D`): the sine of some
 * GPUs is off by hundreds of metres, and what lies on the terrain has to be so by the same.
 */
export const PROJECT = `
const float PI = 3.141592653589793;
uniform mat4 u_globe;
uniform vec4 u_origin; // see Globe
uniform vec4 u_horizon;
uniform float u_transition;
/** The place on the sphere, and the cosine of its latitude. */
vec4 onSphere(vec2 at) {
  vec2 mercator = u_origin.xy + vec2(at.x, -at.y) * u_origin.z;
  float x = mercator.x * PI * 2.0 + PI;
  float t = exp(PI - (mercator.y * PI * 2.0));
  float t2 = t * t;
  float denom = t2 + 1.0;
  float cosLat = (2.0 * t) / denom;
  return vec4(sin(x) * cosLat, (t2 - 1.0) / denom, cos(x) * cosLat, cosLat);
}
vec4 project(vec4 at, out float horizon) {
  vec4 onMap = u_matrix * at;
  horizon = 1.0;
  if (u_transition <= 0.0) return onMap;
  vec4 place = vec4(onSphere(at.xy).xyz * (1.0 + at.z / 6371008.8), 1.0);
  horizon = dot(u_horizon, place);
  return mix(onMap, u_globe * place, u_transition);
}
/** A line is as wide everywhere on a globe, on the flat map wider towards the poles. */
float widthOf(vec2 at) { return u_transition <= 0.0 ? 1.0 : mix(1.0, u_origin.w / onSphere(at).w, u_transition); }
`;
