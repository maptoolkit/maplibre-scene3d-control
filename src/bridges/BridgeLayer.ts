import type { FilterSpecification } from "maplibre-gl";
import { WIDTHS_MAX, type Scope, type TileOptions } from "../MeshLayer";
import { overhangs } from "../groundLines";
import { RoadLayer, type Takeover } from "../RoadLayer";
import { deckLabels, type DeckLabels, type LabelLine } from "./labels";
import { looksAlong, type Look } from "../styleLines";
import { BRIDGE_PARTS, buildMesh, deckRibbon, type Spread } from "./mesh";
import { buildBridges, familyOf, Grid, SNAP_M, type Bridge } from "./network";
import {
  BRIDGE_COLORS,
  bridgeFilter,
  farZoom,
  kindOf,
  STAIRS_FILTER,
  type BridgeKind,
  type BridgePart,
  type BridgePiece,
  type Ground,
  type Point,
} from "./types";

/** Names and shields that go along a line. */
const LINES = ["==", ["geometry-type"], "LineString"] as unknown as FilterSpecification;
export interface BridgeLayerOptions extends TileOptions {
  id: string;
  /** Whether the long bridges go on in tiles one zoom coarser (default yes). */
  far?: () => boolean;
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
    super(options.id, { ...options, tileZoom: farZoom(options.tileZoom) }, { parts: BRIDGE_PARTS, defaults: BRIDGE_COLORS, colors: options.colors });
    this.takeover = options.takeover;
  }
  protected readonly takeover?: Takeover;

  /** The zoom the mesh is built for, in steps: which decks touch and where piers find room depends on their widths. */
  private step = 0;
  /** The widths of the roads on the decks: what the style draws, and how far (m) it reached to each side in the build. */
  private widths: { look: Look; half: number }[] = [];
  private widened = { key: "", by: new Float32Array(WIDTHS_MAX) };

  protected keyOf({ kind }: BridgePiece) {
    return `${kind}${this.step}`;
  }

  /** As wide as the style draws the road at every zoom. */
  protected wider(zoom: number, latitude: number, globalState: Record<string, unknown>) {
    const lines = this.options.lines?.();
    const key = `${zoom}|${lines?.usesState ? JSON.stringify(globalState) : ""}`;
    if (lines && key !== this.widened.key) {
      const by = new Float32Array(WIDTHS_MAX);
      this.widths.forEach(({ look, half }, i) => (by[i] = lines.reachOf(look, zoom, latitude, globalState) - half));
      this.widened = { key, by };
    }
    return this.widened.by;
  }

  /** The width of a road's deck: that of the widest line on it. None where the style draws nothing there. */
  private spreads({ map }: Scope) {
    const lines = this.options.lines?.();
    const [zoom, latitude, globalState] = [map.getZoom(), map.getCenter().lat, map.getGlobalState?.() ?? {}];
    const known = new Map<number[], Spread>();
    this.widths = [];
    this.widened.key = "";
    return (looks: (Look | undefined)[]): Spread | undefined => {
      let widest: Spread | undefined;
      for (const look of new Set(looks)) {
        if (!lines || !look) continue;
        const rows = lines.linesOf(look);
        let spread = known.get(rows);
        if (!spread) {
          const half = lines.reachOf(look, zoom, latitude, globalState);
          // Looks as wide as each other at two zooms are so at all.
          const far = lines.reachOf(look, zoom - 2, latitude, globalState);
          let index = this.widths.findIndex(
            (w) => Math.abs(w.half - half) < 0.01 && Math.abs(lines.reachOf(w.look, zoom - 2, latitude, globalState) - far) < 0.01,
          );
          if (index < 0) index = Math.min(WIDTHS_MAX, this.widths.push({ look, half })) - 1;
          known.set(rows, (spread = { half, index }));
        }
        if (spread.half > (widest?.half ?? 0)) widest = spread;
      }
      return widest;
    };
  }

  protected build(pieces: BridgePiece[], ground: Ground, scope: Scope): Float32Array {
    const ways = this.ways(scope);
    const bridges = buildBridges(pieces, ground, this.recall(scope), ways);
    this.remember(scope, bridges);
    this.label(bridges, pieces, scope);
    this.taken = overhangs(bridges, scope.map.getTerrain()?.exaggeration ?? 1).map((line) => line.map(scope.toMercator));
    // The style's own lines are on all decks, and that of a road is as wide as they are.
    const bare = this.options.models === false;
    const hasRoutes = this.options.lines?.().hasRoutes ?? false;
    const looks = looksAlong(
      pieces.map(({ points, kind, properties = {}, tileZoom = this.tiles.tileZoom }) => ({ points, kind, properties, tileZoom })),
      (hasRoutes ? ways : []).flatMap(({ points, family, look }) => (family && look ? [{ points, kind: family, ...look }] : [])),
    );
    const spreadOf = this.spreads(scope);
    const spreads = new Map<Bridge, Spread | undefined>();
    this.ribbons = bridges.map((bridge) => {
      const family = familyOf(bridge.kind);
      const along = looks(bridge.kind, bridge.stations, family);
      const spread = !bare && family === "road" ? spreadOf(along) : undefined;
      spreads.set(bridge, spread);
      return deckRibbon(bridge, along, bare, spread);
    });
    return buildMesh(
      bare ? [] : bridges,
      ways.filter((way) => way.width > 0),
      (bridge) => spreads.get(bridge),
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
    this.step = Math.round(scope.map.getZoom() * 2) / 2;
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
    const pieces = collect(bridgeFilter(kinds, tileZoom, this.options.far?.() ?? true));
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
