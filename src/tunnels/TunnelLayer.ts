import type { FilterSpecification } from "maplibre-gl";
import type { Ground } from "../bridges/types";
import type { Scope, TileOptions } from "../MeshLayer";
import type { Steps } from "../mesh";
import { RoadLayer, type Takeover } from "../RoadLayer";
import { looksAlong, sidesOf } from "../styleLines";
import { buildTunnelMesh, TUNNEL_PARTS } from "./mesh";
import { tunnelSteps } from "./tunnels";
import { isCoveredKind, TUNNEL_COLORS, tunnelKindOf, widthOf, type TunnelKind, type TunnelPart, type TunnelPiece } from "./types";

/** Built or not: a path may end at one that is not. */
const TUNNELS = ["==", ["get", "crossing"], "tunnel"] as unknown as FilterSpecification;

/** City railways run under the streets: a walk along one would end up down there, and hardly any line of an app does. */
const UNDER_STREETS: readonly TunnelKind[] = ["light_rail", "tram"];

export interface TunnelLayerOptions extends TileOptions {
  id: string;
  kinds: readonly TunnelKind[];
  colors?: Partial<Record<TunnelPart, string>>;
  /** Of the lines under the ground, on top of the style's own. */
  opacity?: number;
  /** Gets the ways on the ground that would climb the slope above a tunnel's mouth. */
  takeover?: Takeover;
}

/**
 * Draws the tunnels of a vector source's roads where they are, under the map's terrain: portals, and
 * between them the lines of the style, which shine through the ground.
 */
export class TunnelLayer extends RoadLayer<TunnelPart, TunnelPiece> {
  protected readonly buried = true;
  protected readonly ribbonOpacity: number;
  protected readonly takeover?: Takeover;

  constructor(private readonly options: TunnelLayerOptions) {
    super(options.id, options, { parts: TUNNEL_PARTS, defaults: TUNNEL_COLORS, colors: options.colors });
    this.ribbonOpacity = options.opacity ?? 1;
    this.takeover = options.takeover;
  }

  protected keyOf({ kind }: TunnelPiece) {
    return kind;
  }

  protected pieces(scope: Scope): TunnelPiece[] {
    // Without the takeover the style's lines of the others would show as well.
    const kinds = this.takeover ? this.options.kinds : this.options.kinds.filter((k) => !isCoveredKind(k));
    const cut = this.cutter(scope);
    return this.query(scope, TUNNELS).flatMap((feature) => {
      const { properties } = feature;
      const kind = tunnelKindOf(properties, kinds);
      return kind
        ? cut(feature).map((piece) => ({ ...piece, ...this.lookOf(feature), kind, ramp: properties?.ramp === 1, layer: Number(properties?.layer ?? -1) }))
        : [];
    });
  }

  protected *build(pieces: TunnelPiece[], ground: Ground, scope: Scope): Steps<Float32Array> {
    const ways = pieces.length ? this.ways(scope) : [];
    yield;
    const inside = () => this.query(scope, TUNNELS).flatMap((feature) => this.cutter(scope)(feature).map(({ points }) => points));
    const tunnels = yield* tunnelSteps(pieces, ground, this.recall(scope), ways, inside, pieces.length ? this.bridgesBeside(scope) : []);
    this.remember(scope, tunnels);
    yield;
    // A portal has room for the end of the road.
    this.taken = this.options.models === false ? tunnels.flatMap(({ mouths }) => mouths).map((line) => line.map(scope.toMercator)) : [];
    // The style keeps the lines of these kinds, but for those that are down here.
    this.takenTunnels = tunnels.filter(({ kind }) => isCoveredKind(kind)).map(({ stations }) => stations.map(({ x, y }) => scope.toMercator([x, y])));
    const looks = looksAlong(pieces);
    this.ribbons = tunnels.map(({ kind, stations }) => {
      const sides = sidesOf(stations);
      return { points: stations.map((s, i) => ({ ...s, side: sides[i], offset: 0 })), looks: looks(kind, stations) };
    });
    this.courses = tunnels
      .filter(({ kind }) => !UNDER_STREETS.includes(kind))
      .map(({ kind, ramp, stations, open }) => ({
        points: stations.map(({ x, y, base, ground }) => {
          const at = scope.toMercator([x, y]);
          return { x: at[0], y: at[1], base, offset: 0, ground };
        }),
        half: widthOf({ kind, ramp }) / 2,
        track: kind === "railway",
        open,
        buried: true,
      }));
    yield;
    return buildTunnelMesh(this.options.models === false ? [] : tunnels);
  }
}
