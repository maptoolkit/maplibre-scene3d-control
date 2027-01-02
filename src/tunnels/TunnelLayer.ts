import type { FilterSpecification } from "maplibre-gl";
import { closest, distance } from "../bridges/network";
import { longKinds, ofKinds, typeOf, type Ground, type Point } from "../bridges/types";
import type { Scope, TileOptions } from "../MeshLayer";
import type { Steps } from "../mesh";
import { RoadLayer, type Takeover } from "../RoadLayer";
import { bendsOf, sidesOf, type Ribbon } from "../styleLines";
import { EDGE_UNITS, EXTENT, joinCoarse } from "./coarse";
import { FAR_ZOOM, FarTiles, type FarAsk, type FarGift } from "./far";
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

/** Parts of a tunnel in coarse tiles end at each other within this distance (m), and in finer ones it runs this close to them. */
const MEET_M = 12;

/** Whether a line comes by at a point, `near` m beside it at most. */
const passes = (line: { x: number; y: number }[], p: Point, near: number) =>
  line.some((b, i) => i > 0 && closest(p, [line[i - 1].x, line[i - 1].y], [b.x, b.y]).d < near);

/** On ground as level as that of a city, which differs by less than this (m) along the tunnel, its ends hardly change its height: not worth the tiles. */
const RELIEF_M = 20;
const reliefOver = ({ stations }: Tunnel) => {
  const heights = stations.map(({ ground }) => ground).filter((h) => h < 9e3);
  return heights.length ? Math.max(...heights) - Math.min(...heights) : 0;
};

/** So many tunnels that were followed beyond the view are kept for tiles too coarse to find their heights by place. */
const FOLLOWED_MAX = 60;

/** The ends of a tunnel at the edge of what has loaded, and a point a little farther on. */
const openEnds = ({ stations, open }: Tunnel): { p: Point; beyond: Point }[] =>
  [stations, [...stations].reverse()].flatMap(([a, b], i) => {
    if (!open[i]) return [];
    const d = distance([a.x, a.y], [b.x, b.y]) || 1;
    return [{ p: [a.x, a.y], beyond: [a.x + ((a.x - b.x) / d) * MEET_M, a.y + ((a.y - b.y) / d) * MEET_M] }];
  });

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
  /** Loads tiles beyond the view, for the ends of a tunnel that has none in it; they come through {@link TunnelLayer.far}. */
  loadFar?: FarAsk;
}

/**
 * Draws the tunnels of a vector source's roads where they are, under the map's terrain: portals, and
 * between them the lines of the style, which shine through the ground.
 */
export class TunnelLayer extends RoadLayer<TunnelPart, TunnelPiece> {
  protected readonly buried = true;
  protected readonly ribbonOpacity: number;
  protected readonly takeover?: Takeover;
  readonly far?: FarTiles;
  /** For which ends the tiles beyond the view have been looked through, and all that they have been asked for. */
  private lookedFor = "";
  private readonly sought = new Set<string>();
  /** The tunnels found there, in mercator and with their heights. */
  private followed: { kind: TunnelKind; points: { x: number; y: number; base: number }[] }[] = [];

  constructor(private readonly options: TunnelLayerOptions) {
    super(options.id, options, { parts: TUNNEL_PARTS, defaults: TUNNEL_COLORS, colors: options.colors });
    this.ribbonOpacity = options.opacity ?? 1;
    this.takeover = options.takeover;
    this.far = options.loadFar && new FarTiles(options.loadFar);
  }

  protected keyOf({ kind }: TunnelPiece) {
    return `${kind}${this.far?.version ?? ""}`;
  }

  get isIdle() {
    return super.isIdle && !this.far?.isWaiting;
  }

  /** Takes a tile beyond the view that was asked for. */
  give(gift: FarGift) {
    if (this.far?.give(gift)) this.update();
  }

  protected forget() {
    super.forget();
    this.lookedFor = "";
    this.sought.clear();
    this.followed = [];
  }

  /** How far (m) a line in tiles of this zoom may be from the same one in those beyond the view. */
  private nearM(scope: Scope, zoom: number) {
    return Math.max(MEET_M, (this.tileM(scope, zoom) / EXTENT) * EDGE_UNITS);
  }

  /** As `recall`, and for an end in coarse tiles also where the line that was followed runs a little beside it. */
  private recallEnds(scope: Scope, tunnels: { tileZoom: number }[]) {
    const recall = this.recall(scope);
    const zoom = tunnels.reduce((least, { tileZoom }) => Math.min(least, tileZoom), FAR_ZOOM);
    if (zoom >= FAR_ZOOM || !this.followed.length) return recall;
    const near = this.nearM(scope, zoom);
    return (kind: TunnelKind, x: number, y: number) => {
      const known = recall(kind, x, y);
      if (known !== undefined) return known;
      let best: { d: number; base: number } | undefined;
      for (const { kind: other, points } of this.followed) {
        if (other !== kind) continue;
        for (let i = 1; i < points.length; i++) {
          const [a, b] = [scope.fromMercator([points[i - 1].x, points[i - 1].y]), scope.fromMercator([points[i].x, points[i].y])];
          const { d, t } = closest([x, y], a, b);
          if (d < (best?.d ?? near)) best = { d, base: points[i - 1].base + (points[i].base - points[i - 1].base) * t };
        }
      }
      return best?.base;
    };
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
    const beside = near ? this.bridgesBeside(scope) : [];
    const solve = () => tunnelSteps(joined, ground, this.recallEnds(scope, joined), ways, inside, beside);
    let tunnels = yield* solve();
    if (yield* this.lookBeyond(tunnels, scope, joined)) tunnels = yield* solve();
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
    const recall = this.recallEnds(scope, joined);
    const tunnels = yield* tunnelSteps(joined, ground, (kind, x, y) => heightAt([x, y]) ?? recall(kind, x, y));
    return tunnels.map((tunnel) => this.ribbonOf(tunnel, scope));
  }

  /**
   * How deep a tunnel lies follows from its ends. Where the view has none of them it would go by the ground that happens to
   * have loaded, and jump with every other tile: then it is followed to them through coarse tiles beyond the view, and its
   * heights are remembered as if the map had been there. Whether there are new ones now; if not, tiles may be on their way.
   */
  private *lookBeyond(tunnels: Tunnel[], scope: Scope, joined: TunnelPiece[]): Steps<boolean> {
    const { far } = this;
    const { source } = this.options;
    const terrain = scope.map.getTerrain()?.source;
    if (!far || !terrain) return false;
    const recall = this.recallEnds(scope, joined);
    const long = longKinds(this.options.kinds);
    // What is still to come in the view itself may have the end.
    const due = scope.loaded ? [] : (scope.map.coveringTiles?.({ tileSize: 512 }) ?? []).map(({ canonical }) => canonical);
    const isDue = (p: Point) => {
      const [x, y] = scope.toMercator(p);
      return due.some((tile) => Math.floor(x * 2 ** tile.z) === tile.x && Math.floor(y * 2 ** tile.z) === tile.y);
    };
    const loose = tunnels.flatMap((tunnel) => {
      const { kind, looks } = tunnel;
      if (!long.includes(kind) || reliefOver(tunnel) < RELIEF_M) return [];
      const near = this.nearM(scope, Math.min(...looks.map(({ tileZoom }) => tileZoom)));
      return openEnds(tunnel).flatMap(({ p, beyond }) => (recall(kind, ...p) === undefined && !isDue(beyond) ? [{ kind, p, near }] : []));
    });
    if (!loose.length) return false;
    const key = `${far.version}|${loose.map(({ kind, p }) => kind + scope.toMercator(p).map((v) => Math.round(v * 1e7))).join()}`;
    if (key === this.lookedFor) return false;
    this.lookedFor = key;
    // Each end is followed once; a tunnel whose own ends the tiles do not have would go on for ever.
    const places = loose.map(({ kind, p }) => kind + scope.toMercator(p).map((v) => Math.round(v * 1e5)));
    const isNew = places.some((place) => !this.sought.has(place));
    for (const place of places) this.sought.add(place);
    const tileOf = (p: Point) => scope.toMercator(p).map((v) => Math.floor(v * 2 ** FAR_ZOOM));
    const wanted = loose.map(({ p }) => tileOf(p));
    const { lng, lat } = scope.map.getCenter();
    const map = far.map(source, terrain, [lng, lat]);
    let found = false;
    if (map) {
      const there: Scope = { ...scope, map, loaded: true, read: undefined, cut: undefined };
      const pieces = yield* joinCoarse(
        this.pieces(there),
        () => true,
        (zoom) => this.tileM(scope, zoom),
      );
      yield;
      const all = yield* tunnelSteps(pieces, (x, y) => map.terrain.getDrawnElevationForLngLat(there.toLngLat([x, y])));
      yield;
      // Those that have a loose end in the view, and what hangs together with them.
      const near = new Set(all.filter(({ kind, stations }) => loose.some((end) => end.kind === kind && passes(stations, end.p, end.near))));
      const endsOf = ({ stations }: Tunnel) => [stations[0], stations[stations.length - 1]];
      const meet = (a: Tunnel, b: Tunnel) => endsOf(a).some((p) => endsOf(b).some((q) => distance([p.x, p.y], [q.x, q.y]) < MEET_M));
      for (const tunnel of near) for (const other of all) if (!near.has(other) && meet(tunnel, other)) near.add(other);
      for (const tunnel of near) {
        if (tunnel.settled) {
          this.remember(there, this.forMemory(tunnel, 0));
          const points = tunnel.stations.map(({ x, y, base }) => {
            const at = scope.toMercator([x, y]);
            return { x: at[0], y: at[1], base };
          });
          this.followed = [...this.followed.slice(1 - FOLLOWED_MAX), { kind: tunnel.kind, points }];
          found = true;
        }
        for (const { beyond } of openEnds(tunnel)) wanted.push(tileOf(beyond));
      }
    }
    far.want(
      source,
      terrain,
      wanted.map(([x, y]) => ({ x, y })),
      isNew,
    );
    return found;
  }

  /** The heights to remember of a tunnel, also between stations that are farther apart than the finer tiles look. */
  private forMemory(tunnel: Tunnel, least = REMEMBER_LONG_M): Pick<Tunnel, "kind" | "settled" | "stations">[] {
    const { kind, settled, stations, looks } = tunnel;
    const zoom = Math.min(...looks.map(({ tileZoom }) => tileZoom));
    if (zoom >= this.options.tileZoom) return [tunnel];
    if (!settled || zoom < REMEMBER_ZOOM || stations[stations.length - 1].at < least) return [];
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
