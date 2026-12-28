import { expect, it } from "vitest";
import { approaches } from "../src/bridges/approaches";
import type { Road } from "../src/bridges/types";

it("goes on to the very end of a way that ends in a cliff, at the mouth of a tunnel", () => {
  const way: Road = {
    points: [
      [0, 0],
      [13.5, 0],
    ],
    width: 4,
    family: "track",
  };
  const [on] = approaches([{ at: [0, 0], from: [-10, 0], kind: "railway", length: 50 }], [way], (x) => Math.max(0, x) * 2);
  expect(on[on.length - 1][0]).toBeCloseTo(13.5);
});
