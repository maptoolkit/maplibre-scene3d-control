import { PbfWriter } from "pbf";

export const EXTENT = 4096;

/** A vector tile with lines in the layer "road", every property a string or a number. */
export function tileOf(lines: { properties: Record<string, string | number>; points: [number, number][] }[]) {
  const keys: string[] = [];
  const values: (string | number)[] = [];
  const at = <T>(list: T[], v: T) => (list.includes(v) ? list.indexOf(v) : list.push(v) - 1);
  const zigzag = (v: number) => (v << 1) ^ (v >> 31);
  const pbf = new PbfWriter();
  pbf.writeMessage(
    3,
    (_: null, layer: PbfWriter) => {
      layer.writeVarintField(15, 2);
      layer.writeStringField(1, "road");
      lines.forEach(({ properties, points }, i) =>
        layer.writeMessage(
          2,
          (_: null, feature: PbfWriter) => {
            feature.writeVarintField(1, i + 1);
            feature.writePackedVarint(
              2,
              Object.entries(properties).flatMap(([k, v]) => [at(keys, k), at(values, v)]),
            );
            feature.writeVarintField(3, 2);
            const delta = points.map(([x, y], k) => [x - (points[k - 1]?.[0] ?? 0), y - (points[k - 1]?.[1] ?? 0)].map(zigzag));
            feature.writePackedVarint(4, [9, ...delta[0], ((points.length - 1) << 3) | 2, ...delta.slice(1).flat()]);
          },
          null,
        ),
      );
      for (const key of keys) layer.writeStringField(3, key);
      for (const value of values)
        layer.writeMessage(4, (_: null, v: PbfWriter) => (typeof value === "string" ? v.writeStringField(1, value) : v.writeVarintField(5, value)), null);
      layer.writeVarintField(5, EXTENT);
    },
    null,
  );
  return pbf.finish();
}
