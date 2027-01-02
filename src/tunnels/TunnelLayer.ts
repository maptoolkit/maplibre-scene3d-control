import type { FilterSpecification } from "maplibre-gl";
import { longKinds, ofKinds, typeOf, type Ground, type Point } from "../bridges/types";
import type { Scope, TileOptions } from "../MeshLayer";
import type { Steps } from "../mesh";
import { RoadLayer, type Takeover } from "../RoadLayer";
import { bendsOf, sidesOf, type Ribbon } from "../styleLines";
import { joinCoarse } from "./coarse";
import { buildTunnelMesh, TUNNEL_PARTS } from "./mesh";
import { tunnelSteps, type Tunnel } from "./tunnels";
import { isCoveredKind, TUNNEL_COLORS, tunnelKindOf, widthOf, type TunnelKind, type TunnelPart, type TunnelPiece } from "./types";

/** Built or not: a path may end at one that is not. */
const TUNNELS = ["==", ["get", "crossing"], "tunnel"] as unknown as FilterSpecification;

/**
 * From this zoom of the tiles on the course of a tunnel is exact enough for its heights to serve in finer tiles, too, if it
 * is so long (m) that they may show neither of its ends. They look for them in cells of this size (m).
 */
const REMEMBER_ZOOM = 12;
const REMEMBER_LONG_M = 2000;
const REMEMBER_M = 10;

/** Near its ends a coarse tunnel may come out of the terrain as it is drawn: within this many of its cells it counts as below. */
const BELOW_CELLS = 3;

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
    const long = longKinds(kinds);
    const coarse = ["all", ["<", ["zoom"], this.options.tileZoom], TUNNELS, ofKinds(long)] as unknown as FilterSpecification;
    const far = long.length ? this.query(scope, coarse, undefined, true) : [];
    // A tunnel goes on from one zoom to another: then both are cut the same way.
    const cut = this.cutter(scope, far.length ? (ofKinds(long) as unknown as FilterSpecification) : undefined);
    return [...this.query(scope, TUNNELS), ...far].flatMap((feature) => {
      const { properties } = feature;
      const kind = tunnelKindOf(properties, kinds);
      return kind
        ? cut(feature).map((piece) => ({ ...piece, ...this.lookOf(feature), kind, ramp: properties?.ramp === 1, layer: Number(properties?.layer ?? -1) }))
        : [];
    });
  }

  protected *build(pieces: TunnelPiece[], ground: Ground, scope: Scope): Steps<Float32Array> {
    const isFar = ({ tileZoom }: TunnelPiece) => tileZoom < this.options.tileZoom;
    // From afar there are no portals, and nothing else that has to do with what runs on the ground.
    const near = !pieces.every(isFar);
    const ways = near ? this.ways(scope) : [];
    yield;
    const inside = () => this.query(scope, TUNNELS).flatMap((feature) => this.cutter(scope)(feature).map(({ points }) => points));
    const joined = pieces.some(isFar) ? yield* joinCoarse(pieces, isFar, (zoom) => this.tileM(scope, zoom)) : pieces;
    yield;
    const tunnels = yield* tunnelSteps(joined, ground, this.recall(scope), ways, inside, near ? this.bridgesBeside(scope) : []);
    this.remember(
      scope,
      tunnels.flatMap((tunnel) => this.forMemory(tunnel)),
    );
    yield;
    // A portal has room for the end of the road.
    this.taken = this.options.models === false ? tunnels.flatMap(({ mouths }) => mouths).map((line) => line.map(scope.toMercator)) : [];
    // The style keeps the lines of these kinds, but for those that are down here.
    this.takenTunnels = tunnels.filter(({ kind }) => isCoveredKind(kind)).map(({ stations }) => stations.map(({ x, y }) => scope.toMercator([x, y])));
    yield;
    this.ribbons = tunnels.map((tunnel) => this.ribbonOf(tunnel, scope));
    yield;
    this.courses = tunnels
      .filter(({ kind }) => !UNDER_STREETS.includes(kind))
      .map(({ kind, ramp, stations, open, looks }) => ({
        points: stations.map(({ x, y, base, ground }) => {
          const at = scope.toMercator([x, y]);
          return { x: at[0], y: at[1], base, offset: 0, ground };
        }),
        half: widthOf({ kind, ramp }) / 2,
        track: kind === "railway",
        open,
        buried: true,
        ...(looks.some(isFar) ? { zoom: Math.min(...looks.map(({ tileZoom }) => tileZoom)) } : {}),
      }));
    yield;
    const exaggeration = scope.map.getTerrain()?.exaggeration ?? 1;
    this.naming = {
      sort: "tunnels",
      courses: tunnels.map(({ kind, stations, looks }) => ({
        type: typeOf(kind),
        zoom: Math.min(...looks.map(({ tileZoom }) => tileZoom)),
        points: stations.map(({ x, y, base }) => ({ x, y, height: base * exaggeration })),
        apart: Math.max(...stations.map(({ base, ground }) => Math.abs(base - ground))) * exaggeration,
      })),
      roads: pieces.flatMap((piece) =>
        isFar(piece) ? [] : [{ points: piece.points, properties: piece.properties, sourceLayer: this.options.sourceLayer, name: false, symbols: true }],
      ),
    };
    return buildTunnelMesh(this.options.models === false ? [] : tunnels);
  }

  private ribbonOf(tunnel: Tunnel, scope: Scope): Ribbon {
    const zoom = Math.min(...tunnel.looks.map(({ tileZoom }) => tileZoom));
    const isNear = zoom >= this.options.tileZoom;
    const { stations, looks } = isNear ? tunnel : bendsOf(tunnel.stations, tunnel.looks, true);
    const sides = sidesOf(stations);
    const farther = isNear ? 0 : this.cellM(scope, zoom) * BELOW_CELLS;
    return { points: stations.map(({ x, y, at, base, ground }, i) => ({ x, y, at, base, ground, side: sides[i], offset: 0 })), looks, farther };
  }

  /** The style draws the others until a build takes them over. */
  protected firstPieces(scope: Scope) {
    return this.pieces(scope).filter(({ kind }) => !isCoveredKind(kind));
  }
  protected *first(pieces: TunnelPiece[], ground: Ground, scope: Scope, heightAt: (p: Point) => number | undefined): Steps<Ribbon[]> {
    const isFar = ({ tileZoom }: TunnelPiece) => tileZoom < this.options.tileZoom;
    const joined = pieces.some(isFar) ? yield* joinCoarse(pieces, isFar, (zoom) => this.tileM(scope, zoom)) : pieces;
    yield;
    const recall = this.recall(scope);
    const tunnels = yield* tunnelSteps(joined, ground, (kind, x, y) => heightAt([x, y]) ?? recall(kind, x, y));
    return tunnels.map((tunnel) => this.ribbonOf(tunnel, scope));
  }

  /** The heights to remember of a tunnel, also between stations that are farther apart than the finer tiles look. */
  private forMemory(tunnel: Tunnel): Pick<Tunnel, "kind" | "settled" | "stations">[] {
    const { kind, settled, stations, looks } = tunnel;
    const zoom = Math.min(...looks.map(({ tileZoom }) => tileZoom));
    if (zoom >= this.options.tileZoom) return [tunnel];
    if (!settled || zoom < REMEMBER_ZOOM || stations[stations.length - 1].at < REMEMBER_LONG_M) return [];
    const between = stations.slice(1).flatMap((b, i) => {
      const a = stations[i];
      const n = Math.max(1, Math.round((b.at - a.at) / REMEMBER_M));
      return Array.from({ length: n }, (_, k) => {
        const t = (k + 1) / n;
        return { ...b, x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, base: a.base + (b.base - a.base) * t };
      });
    });
    return [{ kind, settled, stations: [stations[0], ...between] }];
  }
}
