import { MercatorCoordinate } from "maplibre-gl";
import { describe, expect, it } from "vitest";
import { matrixAround, viewAround } from "../src/globe";

const mainMatrix = new Float32Array([1, 0.2, 0.1, 0, -0.3, 1.5, 0.4, 0.2, 0.7, -0.1, 2, 0.5, 0.1, 0.3, -0.2, 3]);
const fallbackMatrix = [2, 0, 0, 0.1, 0, 2, 0, 0.1, 0, 0, 1, 0.3, -1, -1, 0, 1];
const origin = MercatorCoordinate.fromLngLat({ lng: 13.6, lat: 60 });
const view = (projectionTransition: number) =>
  viewAround(origin, { mainMatrix, fallbackMatrix, projectionTransition, clippingPlane: [0, 0, 1, -0.5] } as unknown as Parameters<typeof viewAround>[1]);

describe("the view of the map", () => {
  it("is that of the flat map unless the map is a globe", () => {
    expect(view(0)).toEqual({ matrix: matrixAround(origin, mainMatrix) });
  });

  it("goes over from the flat map to the globe", () => {
    const { matrix, globe } = view(0.2);
    expect(matrix).toEqual(matrixAround(origin, fallbackMatrix));
    expect(globe).toEqual({
      matrix: mainMatrix,
      origin: [origin.x, origin.y, origin.meterInMercatorCoordinateUnits(), expect.closeTo(0.5)],
      horizon: [0, 0, 1, -0.5],
      transition: 0.2,
    });
  });
});
