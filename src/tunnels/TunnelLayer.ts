import type { Ground } from "../bridges/types";
import { kindOf } from "../bridges/types";
import type { Scope, TileOptions } from "../MeshLayer";
import { RoadLayer } from "../RoadLayer";
import { buildTunnelMesh, TUNNEL_PARTS } from "./mesh";
import { buildTunnels } from "./tunnels";
import { TUNNEL_COLORS, tunnelFilter, type TunnelKind, type TunnelPart, type TunnelPiece } from "./types";

/** From this zoom on the lines have their real width. */
const FULL_ZOOM = 16.5;

export interface TunnelLayerOptions extends TileOptions {
  id: string;
  kinds: readonly TunnelKind[];
  colors?: Partial<Record<TunnelPart, string>>;
  line?: "dashed" | "solid" | "none";
  opacity?: number;
}

/** Draws the tunnels of a vector source's roads where they are, under the map's terrain: portals, and a faint line that shines through. */
export class TunnelLayer extends RoadLayer<TunnelPart, TunnelPiece> {
  /** How much wider than built the lines are drawn at the map's zoom. */
  private grow = 1;

  constructor(private readonly options: TunnelLayerOptions) {
    super(options.id, options, { parts: TUNNEL_PARTS, defaults: TUNNEL_COLORS, colors: options.colors });
    this.buriedOpacity = options.opacity ?? 0.35;
  }

  protected keyOf({ kind }: TunnelPiece) {
    return `${kind}${this.grow}`;
  }

  protected pieces(scope: Scope): TunnelPiece[] {
    // In steps, so that not every little move of the map builds anew.
    this.grow = Math.max(1, 2 ** (FULL_ZOOM - Math.round(scope.map.getZoom() * 2) / 2));
    const { kinds, tileZoom } = this.options;
    const cut = this.cutter(scope);
    return this.query(scope, tunnelFilter(kinds, tileZoom)).flatMap((feature) => {
      const { properties } = feature;
      const kind = kindOf(properties, kinds) as TunnelKind | undefined;
      return kind ? cut(feature).map((piece) => ({ ...piece, kind, ramp: properties?.ramp === 1, layer: Number(properties?.layer ?? -1) })) : [];
    });
  }

  protected build(pieces: TunnelPiece[], ground: Ground, scope: Scope): Float32Array {
    const tunnels = buildTunnels(pieces, ground, this.recall(scope), pieces.length ? this.ways(scope) : []);
    this.remember(scope, tunnels);
    const { vertices, buried } = buildTunnelMesh(tunnels, { grow: this.grow, line: this.options.line });
    this.buried = buried;
    return vertices;
  }
}
