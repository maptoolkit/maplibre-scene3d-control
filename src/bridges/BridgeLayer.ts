import type { FilterSpecification } from "maplibre-gl";
import { MeshLayer, type Scope, type TileOptions } from "../MeshLayer";
import { LONGEST } from "./approaches";
import { deckLabels, type DeckLabels, type LabelLine } from "./labels";
import { BRIDGE_PARTS, buildMesh } from "./mesh";
import { buildBridges, Grid, SNAP_M, type Bridge } from "./network";
import {
  BRIDGE_COLORS,
  bridgeFilter,
  kindOf,
  RAMP_WIDTH,
  ROAD_WIDTHS,
  STAIRS_FILTER,
  type BridgeKind,
  type BridgePart,
  type BridgePiece,
  type Ground,
  type Point,
  type Road,
} from "./types";

/** Size of a cell of the decks' memory in mercator units (10 m at the equator) and how many cells it holds at most. */
const MEMORY_CELL = 2.5e-7;
const MEMORY_MAX = 50000;
/** Names and shields that go along a line. */
const LINES = ["==", ["geometry-type"], "LineString"] as unknown as FilterSpecification;
/** The cell itself first, then those around it. */
const NEIGHBOURS = [
  [0, 0],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

export interface BridgeLayerOptions extends TileOptions {
  id: string;
  kinds: readonly BridgeKind[];
  colors?: Partial<Record<BridgePart, string>>;
  /** Source layer of the roads' names; with `onLabels` the symbols for the decks are worked out on every build. */
  labelLayer?: string;
  onLabels?: (labels: DeckLabels) => void;
}

/** Draws the bridges of a vector source's roads as generic 3D bridges over the map's terrain. */
export class BridgeLayer extends MeshLayer<BridgePart, BridgePiece> {
  /** Heights of the decks seen so far, by kind and place, and the terrain they stand on. */
  private readonly decks = new Map<string, number>();

  constructor(private readonly options: BridgeLayerOptions) {
    super(options.id, options, { parts: BRIDGE_PARTS, defaults: BRIDGE_COLORS, colors: options.colors });
  }

  protected forget() {
    this.decks.clear();
  }

  /** The way that goes on at an end may be in the next tile. */
  protected readonly reach = LONGEST;

  protected keyOf({ kind }: BridgePiece) {
    return kind;
  }

  protected build(pieces: BridgePiece[], ground: Ground, scope: Scope): Float32Array {
    const { loaded, toMercator } = scope;
    // Decks whose both ends were in view keep their height when the map moves on and an end goes out of it.
    const place = (x: number, y: number) => toMercator([x, y]).map((v) => Math.floor(v / MEMORY_CELL));
    const recall = (kind: BridgeKind, x: number, y: number) => {
      const [cx, cy] = place(x, y);
      for (const [i, j] of NEIGHBOURS) {
        const h = this.decks.get(`${kind}${cx + i},${cy + j}`);
        if (h !== undefined) return h;
      }
      return undefined;
    };
    const ways = this.ways(scope);
    const bridges = buildBridges(pieces, ground, recall, ways);
    if (this.decks.size > MEMORY_MAX) this.decks.clear();
    // Not from coarse terrain or half of an interchange while tiles still load.
    if (loaded) for (const { kind, settled, stations } of bridges) if (settled) for (const s of stations) this.decks.set(`${kind}${place(s.x, s.y)}`, s.base);
    this.label(bridges, pieces, scope);
    return buildMesh(
      bridges,
      ways.filter((way) => way.width > 0),
    );
  }

  /** The arrows, names and shields that belong on the decks. */
  private label(bridges: Bridge[], pieces: BridgePiece[], scope: Scope) {
    const { labelLayer, onLabels, sourceLayer } = this.options;
    if (!labelLayer || !onLabels) return;
    const cut = this.cutter(scope);
    const lines: LabelLine[] = pieces.map(({ points, properties = {} }) => ({ points, properties, sourceLayer, name: false, symbols: true }));
    if (bridges.length)
      for (const feature of this.query(scope, LINES, labelLayer)) {
        const properties: Record<string, unknown> = feature.properties ?? {};
        const { name, ref } = properties;
        for (const { points } of cut(feature)) lines.push({ points, properties, sourceLayer: labelLayer, name: !!name, symbols: !!ref });
      }
    const { map, toLngLat } = scope;
    onLabels(deckLabels(bridges, lines, { toLngLat, exaggeration: map.getTerrain()?.exaggeration ?? 1, lat: map.getCenter().lat }));
  }

  /** What runs on the ground: piers keep off it, and the bridges go over into it. */
  private ways(scope: Scope): Road[] {
    const filter = [
      "all",
      ["!", ["in", ["get", "crossing"], ["literal", ["bridge", "tunnel"]]]],
      ["in", ["get", "type"], ["literal", [...Object.keys(ROAD_WIDTHS), "path"]]],
    ] as never;
    const cut = this.cutter(scope);
    return this.query(scope, filter).flatMap((feature) => {
      const { properties } = feature;
      const type = String(properties?.type);
      const width = type === "path" ? 0 : properties?.ramp === 1 ? RAMP_WIDTH : ROAD_WIDTHS[type];
      const family = type === "path" ? "path" : type === "railway" ? "track" : "road";
      return cut(feature).map(({ points }): Road => ({ points, width, family }));
    });
  }

  protected pieces(scope: Scope): BridgePiece[] {
    const { kinds, tileZoom } = this.options;
    const cut = this.cutter(scope);
    const collect = (filter: FilterSpecification, wanted?: (points: Point[]) => boolean) =>
      this.query(scope, filter).flatMap((feature): BridgePiece[] => {
        const { properties } = feature;
        const kind = kindOf(properties, kinds);
        return kind
          ? cut(feature, wanted).map((piece) => ({
              ...piece,
              kind,
              ramp: properties?.ramp === 1,
              layer: Number(properties?.layer ?? 0),
              properties: properties ?? {},
            }))
          : [];
      });
    const pieces = collect(bridgeFilter(kinds, tileZoom));
    // The stairs up to a path's bridge are not part of it in the data.
    if (kinds.includes("path") && kinds.includes("steps")) {
      const ends = new Grid<Point>(SNAP_M);
      for (const { kind, points } of pieces) if (kind === "path") for (const p of [points[0], points[points.length - 1]]) ends.add(...p, p);
      const atEnd = (p: Point) => ends.near(...p).some((e) => Math.hypot(e[0] - p[0], e[1] - p[1]) < SNAP_M);
      pieces.push(...collect(STAIRS_FILTER, (points) => atEnd(points[0]) !== atEnd(points[points.length - 1])));
    }
    return pieces;
  }
}
