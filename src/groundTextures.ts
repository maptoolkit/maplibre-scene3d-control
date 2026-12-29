import type { Map as MaplibreMap, MapSourceDataEvent } from "maplibre-gl";

/** The layers MapLibre draws into the textures it lays over the terrain. */
const ON_GROUND = new Set(["background", "fill", "line", "raster", "hillshade", "color-relief"]);

type Handler = (event: MapSourceDataEvent, terrainSource: string) => void;

/** Whether what lies on the ground can have anything of a source. */
function onGround(map: MaplibreMap, source: string): boolean {
  return map.getLayersOrder().some((id) => {
    const layer = map.getLayer(id);
    // A custom layer on the ground does not say what it reads.
    if (layer?.type === "custom") return !!(layer as { implementation?: { renderToTerrainTile?: unknown } }).implementation?.renderToTerrainTile;
    return !!layer && layer.source === source && ON_GROUND.has(layer.type);
  });
}

/**
 * With terrain, MapLibre keeps what lies on the ground as textures, and draws those below a tile anew, with all layers
 * of the style, whenever a tile of any source has loaded: also of one that has only symbols or 3D. While the map moves
 * that is the largest part of the work on the GPU. This leaves the textures as they are where the source has nothing on
 * the ground, and where `later` says that they are drawn anew once all of its tiles are there.
 *
 * Gives a function that takes it back; does nothing where MapLibre is built in another way.
 */
export function keepTextures(map: MaplibreMap, later: (source: string) => boolean): () => void {
  const inner = map as unknown as { _handleTerrainDataEvent?: Handler };
  const own = inner._handleTerrainDataEvent;
  if (typeof own !== "function") return () => {};
  const ours: Handler = (event, terrainSource) => {
    const { sourceId, tile, source } = event;
    if (tile && sourceId && sourceId !== terrainSource && source?.type !== "image" && (later(sourceId) || !onGround(map, sourceId))) return;
    own.call(map, event, terrainSource);
  };
  inner._handleTerrainDataEvent = ours;
  return () => {
    if (inner._handleTerrainDataEvent === ours) inner._handleTerrainDataEvent = own;
  };
}

/** What of a source in MapLibre {@link keepForLabels} needs. */
interface States {
  revision: number;
  stateChanges: Record<string, unknown>;
  deletedStates: Record<string, unknown>;
  coalesceChanges: (...args: unknown[]) => void;
}
interface Manager {
  _state?: Partial<States>;
  getState?: () => Partial<States>;
}
const kept = new WeakSet<Manager>();

/**
 * MapLibre also draws all of the ground anew when a feature state of a source changes that has anything on it, though
 * that be the state of a name, which stands above it. This leaves the ground as it is where all that has changed is of a
 * source layer with symbols only. It stays for as long as the source is there: elsewhere it changes nothing.
 */
export function keepForLabels(map: MaplibreMap, source: string, sourceLayer: string) {
  const manager = (map as unknown as { style?: { tileManagers?: Record<string, Manager> } }).style?.tileManagers?.[source];
  const state = manager?._state;
  if (!manager || !state || kept.has(manager)) return;
  const { coalesceChanges, stateChanges, deletedStates, revision } = state;
  if (typeof manager.getState !== "function" || typeof coalesceChanges !== "function" || !stateChanges || !deletedStates || typeof revision !== "number")
    return;
  kept.add(manager);
  const onlySymbols = () =>
    map.getLayersOrder().every((id) => {
      const layer = map.getLayer(id);
      return layer?.source !== source || layer.sourceLayer !== sourceLayer || layer.type === "symbol";
    });
  let ignored = 0;
  state.coalesceChanges = function (this: States, ...args) {
    const changed = [...Object.keys(this.stateChanges), ...Object.keys(this.deletedStates)];
    const before = this.revision;
    coalesceChanges.apply(this, args);
    if (this.revision !== before && changed.every((layer) => layer === sourceLayer) && onlySymbols()) ignored += this.revision - before;
  };
  // The same for all who ask, but for the number by which the ground sees that something has changed.
  const seen = Object.create(state, { revision: { get: () => state.revision! - ignored } }) as States;
  manager.getState = () => seen;
}
