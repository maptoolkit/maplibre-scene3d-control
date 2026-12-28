import type { Ground } from "../bridges/types";
import { kindOf } from "../bridges/types";
import type { Scope, TileOptions } from "../MeshLayer";
import type { Steps } from "../mesh";
import { RoadLayer, type Takeover } from "../RoadLayer";
import { looksAlong, sidesOf } from "../styleLines";
import { buildTunnelMesh, TUNNEL_PARTS } from "./mesh";
import { buildTunnels } from "./tunnels";
import { TUNNEL_COLORS, tunnelFilter, widthOf, type TunnelKind, type TunnelPart, type TunnelPiece } from "./types";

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
    const { kinds, tileZoom } = this.options;
    const cut = this.cutter(scope);
    return this.query(scope, tunnelFilter(kinds, tileZoom)).flatMap((feature) => {
      const { properties } = feature;
      const kind = kindOf(properties, kinds) as TunnelKind | undefined;
      return kind
        ? cut(feature).map((piece) => ({ ...piece, ...this.lookOf(feature), kind, ramp: properties?.ramp === 1, layer: Number(properties?.layer ?? -1) }))
        : [];
    });
  }

  protected *build(pieces: TunnelPiece[], ground: Ground, scope: Scope): Steps<Float32Array> {
    const ways = pieces.length ? this.ways(scope) : [];
    yield;
    const tunnels = buildTunnels(pieces, ground, this.recall(scope), ways, pieces.length ? this.bridgesBeside(scope) : []);
    this.remember(scope, tunnels);
    yield;
    // A portal has room for the end of the road.
    this.taken = this.options.models === false ? tunnels.flatMap(({ mouths }) => mouths).map((line) => line.map(scope.toMercator)) : [];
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
