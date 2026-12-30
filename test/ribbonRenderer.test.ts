import { describe, expect, it } from "vitest";
import { cameraHeight } from "../src/RibbonRenderer";

describe("cameraHeight", () => {
  /** A camera at 100, 200 and that height that looks down, `tilt` away from straight. */
  const matrix = (height: number, tilt: number) => {
    const [c, s] = [Math.cos(tilt), Math.sin(tilt)];
    const eye = [100, 200, height];
    const rows = [
      [1.2, 0, 0],
      [0, 1.8 * c, 1.8 * s],
      [0, 1.01 * s, -1.01 * c],
      [0, s, -c],
    ];
    const from = rows.map((row) => -row.reduce((sum, v, i) => sum + v * eye[i], 0));
    from[2] -= 2; // the near plane
    return new Float32Array([0, 1, 2].flatMap((column) => rows.map((row) => row[column])).concat(from));
  };

  it("is read from the matrix, however the map is tilted", () => {
    for (const height of [50, 2400, 90000]) for (const tilt of [0, 0.7, 1.4]) expect(cameraHeight(matrix(height, tilt)) / height).toBeCloseTo(1, 3);
  });
});
