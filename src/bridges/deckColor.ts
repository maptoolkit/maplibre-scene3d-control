import { normalizePropertyExpression } from "@maplibre/maplibre-gl-style-spec";
import type { Map as MaplibreMap } from "maplibre-gl";

type Rgb = [r: number, g: number, b: number];
/** Colour (premultiplied) and opacity of a layer at a zoom. */
type Paint = (zoom: number, globalState: Record<string, unknown>) => { r: number; g: number; b: number; a: number };

/** The styles' layer that draws the outlines of bridges. */
const BRIDGE_AREA_LAYER = "road_bridge_area";

const POLYGON = 3;
const PARAMETERS = { interpolated: true, parameters: ["zoom", "feature", "global-state"] };
const SPEC = {
  color: { type: "color", default: "#000000", expression: PARAMETERS, "property-type": "data-driven" },
  opacity: { type: "number", default: 1, expression: PARAMETERS, "property-type": "data-driven" },
};

function paintOf(type: string, values: Record<string, unknown>): Paint {
  const compile = (what: keyof typeof SPEC) => {
    const name = `${type}-${what}`;
    const expression = normalizePropertyExpression((values[name] ?? SPEC[what].default) as never, name, SPEC[what] as never);
    return (zoom: number, globalState: Record<string, unknown>) =>
      expression.evaluate({ zoom, globalState } as never, { type: POLYGON, properties: { type: "bridge" } } as never, {}) as unknown;
  };
  const [color, opacity] = [compile("color"), compile("opacity")];
  return (zoom, globalState) => {
    const { r, g, b, a } = color(zoom, globalState) as ReturnType<Paint>;
    const o = Number(opacity(zoom, globalState));
    return { r: r * o, g: g * o, b: b * o, a: a * o };
  };
}

/** The paint of the layers that make up the colour, the lowest first; undefined without a layer for the areas or a colour of it. */
function paintsIn(map: MaplibreMap): [type: string, values: Record<string, unknown>][] | undefined {
  if (map.getLayer(BRIDGE_AREA_LAYER)?.type !== "fill") return undefined;
  const read = (id: string, type: string): [string, Record<string, unknown>] => [
    type,
    Object.fromEntries(Object.keys(SPEC).map((what) => [`${type}-${what}`, map.getPaintProperty(id, `${type}-${what}` as never)])),
  ];
  const area = read(BRIDGE_AREA_LAYER, "fill");
  if (area[1]["fill-color"] === undefined) return undefined;
  const background = map.getLayersOrder().find((id) => map.getLayer(id)?.type === "background");
  return background === undefined ? [area] : [read(background, "background"), area];
}

/**
 * How the style of a map shows the area of a bridge on the flat map: its layer for them, which may be translucent, over
 * the background. Call `changed` when the style has: the values are read again then, and compiled only if they differ.
 */
export class BridgeAreaColor {
  private stale = true;
  private key = "";
  private paints?: Paint[];

  constructor(private readonly map: MaplibreMap) {}

  changed() {
    this.stale = true;
  }

  /** Undefined if the style has no such layer. */
  at(zoom: number, globalState: Record<string, unknown>): Rgb | undefined {
    if (this.stale) this.read();
    if (!this.paints) return undefined;
    let under: Rgb = [1, 1, 1];
    for (const paint of this.paints) {
      const { r, g, b, a } = paint(zoom, globalState);
      under = [r + under[0] * (1 - a), g + under[1] * (1 - a), b + under[2] * (1 - a)];
    }
    return under;
  }

  private read() {
    this.stale = false;
    const values = paintsIn(this.map);
    const key = JSON.stringify(values) ?? "";
    if (key === this.key) return;
    this.key = key;
    try {
      this.paints = values?.map(([type, paint]) => paintOf(type, paint));
    } catch {
      this.paints = undefined; // MapLibre would not take the value either
    }
  }
}
