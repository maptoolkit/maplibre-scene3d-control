import type { FilterSpecification } from "maplibre-gl";
import type { Scope, TileOptions } from "../MeshLayer";
import { overhangs } from "../groundLines";
import { RoadLayer, type Takeover } from "../RoadLayer";
import { deckLabels, type DeckLabels, type LabelLine } from "./labels";
import { looksAlong } from "../styleLines";
import { BRIDGE_PARTS, buildMesh, deckRibbon } from "./mesh";
import { buildBridges, familyOf, Grid, SNAP_M, type Bridge } from "./network";
import { BRIDGE_COLORS, bridgeFilter, kindOf, STAIRS_FILTER, type BridgeKind, type BridgePart, type BridgePiece, type Ground, type Point } from "./types";

/** Names and shields that go along a line. */
const LINES = ["==", ["geometry-type"], "LineString"] as unknown as FilterSpecification;
export interface BridgeLayerOptions extends TileOptions {
  id: string;
  kinds: readonly BridgeKind[];
  colors?: Partial<Record<BridgePart, string>>;
  /** Source layer of the roads' names; with `onLabels` the symbols for the decks are worked out on every build. */
  labelLayer?: string;
  onLabels?: (labels: DeckLabels) => void;
  /** Gets the ways on the ground that decks take over beyond their bridges. */
  takeover?: Takeover;
}

/** Draws the bridges of a vector source's roads as generic 3D bridges over the map's terrain. */
export class BridgeLayer extends RoadLayer<BridgePart, BridgePiece> {
  constructor(private readonly options: BridgeLayerOptions) {
    super(options.id, options, { parts: BRIDGE_PARTS, defaults: BRIDGE_COLORS, colors: options.colors });
    this.takeover = options.takeover;
  }
  protected readonly takeover?: Takeover;

  protected keyOf({ kind }: BridgePiece) {
    return kind;
  }

  protected build(pieces: BridgePiece[], ground: Ground, scope: Scope): Float32Array {
    const ways = this.ways(scope);
    const bridges = buildBridges(pieces, ground, this.recall(scope), ways);
    this.remember(scope, bridges);
    this.label(bridges, pieces, scope);
    this.taken = overhangs(bridges, scope.map.getTerrain()?.exaggeration ?? 1).map((line) => line.map(scope.toMercator));
    // A road is the surface of its deck; tracks and paths are the lines of the style on theirs. With the routes along the road as lines on top. Without decks all are lines.
    const bare = this.options.models === false;
    const hasRoutes = this.options.lines?.().hasRoutes ?? false;
    const looks = looksAlong(
      pieces.map(({ points, kind, properties = {}, tileZoom = this.options.tileZoom }) => ({ points, kind, properties, tileZoom })),
      (hasRoutes ? ways : []).flatMap(({ points, family, look }) => (family && look ? [{ points, kind: family, ...look }] : [])),
    );
    this.ribbons = bridges.flatMap((bridge) => {
      const family = familyOf(bridge.kind);
      const routes = !bare && family === "road";
      return routes && !hasRoutes ? [] : [{ ...deckRibbon(bridge, looks(bridge.kind, bridge.stations, family), bare), routes }];
    });
    return buildMesh(
      bare ? [] : bridges,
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
              ...this.lookOf(feature),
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
