# maplibre-scene3d-control

[![License](https://img.shields.io/npm/l/@maptoolkit/maplibre-scene3d-control?style=plastic)](LICENSE)
[![Version](https://img.shields.io/npm/v/@maptoolkit/maplibre-scene3d-control?style=plastic)](https://www.npmjs.com/package/@maptoolkit/maplibre-scene3d-control)

A [MapLibre GL JS](https://maplibre.org/maplibre-gl-js/docs/) control plugin that adds the 3D scene of a Maptoolkit style: 3D buildings, landmarks and glTF vegetation.

Maptoolkit styles name their scene in `metadata["maptoolkit:scene3d"]`. The control reads it whenever the style changes, so switching styles switches the scene. It draws the buildings with a `fill-extrusion` plus [`@maptoolkit/maplibre-3d-layers`](https://www.npmjs.com/package/@maptoolkit/maplibre-3d-layers) (`Fill3DLayer`, `GltfLayer`) and takes care of the rest:

- adds the buildings source with your API key (only for a scene with buildings or landmarks),
- puts the layers under the style's labels,
- keeps the tilt in the global state `pitch`, which the scene's opacity fades read,
- adjusts the style layers the scene names in `style_layers` (e.g. hides the style's own 3D buildings, moves the labels inside a landmark into copies that fade) once the buildings source has loaded, and puts the style's own values back when the scene goes,
- rebuilds the layers after a style change; a diffed `setStyle` that keeps the scene only puts back what the diff dropped and keeps the 3D layers,
- leaves the 3D layers in place when the terrain is switched on, off or changed: they move onto the new heights themselves, without loading again,
- loads the 3D library (with three.js) only once the map reaches zoom 12, and only for a scene with buildings, landmarks or vegetation. Bridges, tunnels and lifts need neither it nor the buildings tiles.

The 3D library comes with the control: you install and import only the control.

## Install

```bash
npm install @maptoolkit/maplibre-scene3d-control maplibre-gl
```

`@maptoolkit/maplibre-3d-layers` and three.js are dependencies of the control and come along. A bundler puts the 3D library into a file of its own that the control loads on demand.

## Usage

```js
import * as maplibregl from "maplibre-gl";
import { Scene3dControl } from "@maptoolkit/maplibre-scene3d-control";
import "@maptoolkit/maplibre-scene3d-control/style.css";

const map = new maplibregl.Map({
  container: "map",
  style: "https://styles.maptoolkit.net/maptoolkit/maptoolkit.summer.json?api_key=YOUR_KEY",
  center: [16.359, 48.21],
  zoom: 16,
  pitch: 70,
  maxPitch: 85,
  canvasContextAttributes: { antialias: true }, // smooth edges on the buildings, soft edges on distant trees
});
map.addControl(new Scene3dControl({ apiKey: "YOUR_KEY" }));
```

That is all: the scene of the style appears from zoom 12, and a style switch brings the next style's scene.

### Without a bundler

The package is ESM-only. Load its standalone build, `dist/maplibre-scene3d-control.standalone.js` (also exported as `@maptoolkit/maplibre-scene3d-control/standalone`). Next to it in `dist/` lies the standalone build of maplibre-3d-layers with three.js included, `maplibre-3d-layers-<version>.standalone.mjs`, and the control loads it from there once the map reaches zoom 12. Point `maplibre-gl` at its module build with an [import map](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/script/type/importmap), as for every MapLibre 6 plugin:

```html
<script type="importmap">
  { "imports": { "maplibre-gl": "https://unpkg.com/maplibre-gl@^6.0.0/dist/maplibre-gl.mjs" } }
</script>
<script type="module">
  import * as maplibregl from "maplibre-gl";
  import { Scene3dControl } from "https://unpkg.com/@maptoolkit/maplibre-scene3d-control@^0.3.0/dist/maplibre-scene3d-control.standalone.js";

  const map = new maplibregl.Map({ container: "map", style, center, zoom, pitch: 70, canvasContextAttributes: { antialias: true } });
  map.addControl(new Scene3dControl({ apiKey: "YOUR_KEY" }));
</script>
```

The file name of the bundled library carries its version, so a new release is a new URL and never meets a cached old copy. To self-host, copy both files and keep them side by side.

## Options

| Option             | Type                                | Default                | Description                                                                                                                                                            |
| ------------------ | ----------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apiKey`           | `string`                            | —                      | Maptoolkit API key, added to the buildings source URL as `api_key`. Without it the buildings source answers 403.                                                       |
| `scene`            | `Scene3dManifest \| string \| null` | the style's            | A scene (or its URL) to show instead of the style's own; `null` shows none.                                                                                            |
| `enabled`          | `boolean`                           | `true`                 | Show the scene right away.                                                                                                                                             |
| `button`           | `boolean`                           | `false`                | Add a 3D button that switches the scene on and off. Without it the control has no UI.                                                                                  |
| `linesOverTerrain` | `boolean`                           | `true`                 | Bridges, tunnels and aerial lifts leave the ground on terrain also where nothing of the style is in 3D, see [Lines without models](#lines-without-models).             |
| `minzoom`          | `number`                            | `12`                   | Zoom from which the 3D library is loaded. The buildings source has no tiles below 12.                                                                                  |
| `modelBase`        | `string`                            | document base URL      | Base for relative model URLs.                                                                                                                                          |
| `library`          | `() => Promise<Scene3dLibrary>`     | the bundled 3D library | Loads the 3D library. Default: `import("@maptoolkit/maplibre-3d-layers")`, in the standalone build the copy next to it. Pass a loader to use another build or version. |
| `worker`           | `boolean`                           | `true`                 | Build bridges, tunnels and lifts in a Web Worker instead of on the map's thread, see [Web Worker](#web-worker).                                                        |
| `idPrefix`         | `string`                            | `"scene3d-"`           | Prefix of the source and layer ids the control adds.                                                                                                                   |

### Web Worker

Bridges, tunnels and aerial lifts are built from the tiles on the map, again and again while it moves. A Web Worker does that, so that the map stays smooth on phones as well. It is part of the bundle and starts from a `blob:` URL: a page with a Content Security Policy needs `worker-src blob:`, as MapLibre itself does for its own. Where there is no worker the control builds on the map's thread, with the same result.

What takes long are piers, decks, portals and everything around them. The lines themselves (roads and tracks on bridges, the lines of tunnels, the cables of lifts) come first: as soon as a tile is there, the worker draws them at about their final height, ahead of any build, so that the road network has no gaps. The finished build replaces them in one go and may shift them a little.

## Methods

| Method                           | Description                                                                                                                                         |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setScene(scene)`                | Show another scene: a manifest, its URL, `null` for none, or `undefined` to go back to the style's own. The same scene again keeps the layers.      |
| `getScene()`                     | The scene shown now, or `null`.                                                                                                                     |
| `setEnabled(on)` / `isEnabled()` | Switch the scene on or off.                                                                                                                         |
| `getLayers()`                    | The maplibre-3d-layers layers on the map, e.g. to drive them frame by frame.                                                                        |
| `whenIdle()`                     | A promise that resolves once all that the control draws for the map as it is now is on it, see [Pictures and recordings](#pictures-and-recordings). |
| `loadLibrary()` / `getLibrary()` | Load the 3D library now instead of at `minzoom`; the loaded library.                                                                                |

### Pictures and recordings

Bridges, tunnels and lifts, and the names on them, follow a while after the map has moved or a tile has loaded. MapLibre's `idle` does not wait for them. Whoever takes a picture or records the map frame by frame waits for `whenIdle()` after every step, then lets the map render once more:

```js
map.jumpTo(camera);
await control.whenIdle();
map.redraw();
```

It covers the tiles of the sources the control reads, every rebuild, the tiles beyond the view in which a [tunnel](#tunnels-tunnels_3d) is followed to its ends, and the names, shields and arrows. It does not wait for the rest of the style; that is what `idle` is for.

## Events

```js
control.on("scene.change", (ev) => console.log(ev.scene)); // built, rebuilt or removed
```

## The scene (`metadata["maptoolkit:scene3d"]`, version 1)

All values are plain MapLibre or maplibre-3d-layers options. Maptoolkit styles get it from [style-family-js](https://github.com/maptoolkit/style-family-js).

```js
{
  version: 1,
  source: "https://…/buildings.json",              // TileJSON of the buildings, without api_key
  building_extruded: { filter, paint, layout },    // fill-extrusion on the source layer buildings2d
  building_3d: { paint, extrusion, style_layers },   // Fill3DLayer on the source layer buildings3d
  landmarks_3d: { position, filter, paint, style_layers }, // the landmarks in buildings3d, a Fill3DLayer of their own
  bridges_3d: { types: ["motorway", "railway"] },  // generic 3D bridges over terrain, drawn by the control itself
  models: { tree_1: "https://static.maptoolkit.net/3d/models/…/Tree.gltf" },
  gltf: [{ id, models: ["tree_1"], source: "mtk", "source-layer": "natural", filter, minzoom, layout, paint, lighting }],
}
```

Every part is optional except `version` and `source`. Before 0.8.0 the building entries were named `lod1`, `fill3d` and `landmarks`; the control still reads a scene with those names, as `building_extruded`, `building_3d` and `landmarks_3d`, and its layers get the new names (`scene3d-building_extruded`, `scene3d-building_3d`, `scene3d-landmarks_3d`). `position` (on `building_extruded`, `building_3d`, `landmarks_3d` and every `gltf` layer) decides where a layer goes: under the style's labels by default (`"below-labels"`, right below the style's first symbol layer), on top of everything with `"top"`, or right below the style layer whose id it names, e.g. `position: "water_waterway_label_rank_4"`. A layer id the style lacks falls back to under the labels, with a console warning. The position only matters against symbol layers (labels, icons): fills and lines always end up under the 3D layers. Vegetation needs the source it names in the style (`mtk` in Maptoolkit styles); a layer whose source the style lacks is left out with a warning.

`landmarks_3d` draws the landmarks that the buildings tiles carry in the source layer `buildings3d` (features with `source: "landmark"`, each face with its `colour`) as a `Fill3DLayer` of their own, so they can have their own paint and their own place among the style's layers:

```js
landmarks_3d: {
  position: "water_waterway_label_rank_2",
  filter: ["==", ["get", "source"], "landmark"], // the default
  paint: { "fill-3d-color": ["to-color", ["get", "colour"], "#ffffff"], "fill-3d-opacity": 1 },
}
```

`building_3d` then leaves those features out: its filter becomes `["all", <its own filter, if any>, ["!", <the landmarks' filter>]]` (expression filters). A scene without `landmarks_3d` keeps them in `building_3d`, drawn as plain buildings. `landmarks_3d` works without `building_3d` and `building_extruded` too; the style's own 3D buildings then stay, unless its `style_layers` hide them. `paint` goes to the `Fill3DLayer` as it is, on `building_3d` as well, including the `fill-3d-ambient-occlusion-*` keys of maplibre-3d-layers ≥ 0.6 (older versions ignore them, and place a landmark like a building instead of rigidly at its anchor).

`style_layers` (on `building_extruded`, `building_3d` and `landmarks_3d`) names style layers the control adjusts while that part shows: a list of groups, each one value for several layers, so a value shared by many layers is written once:

```js
building_3d: {
  …,
  style_layers: [{ layers: ["building_extruded", "building_extruded_multicolored"], layout: { visibility: "none" } }],
},
landmarks_3d: {
  …,
  style_layers: [{
    layers: ["poi_generic_label_rank_4", "place_point_label_rank_5"],
    split: {
      filter: ["==", ["get", "landmark"], 1],
      paint: { "text-opacity": fade, "icon-opacity": fade, "text-opacity-transition": { duration: 0 }, "icon-opacity-transition": { duration: 0 } },
    },
  }],
},
```

A group sets `layout` and `paint` on the layers it names. With `split` (0.10.0) it moves the features `split.filter` picks out of each of those layers into a copy of the layer instead, with the id `<layer id>:<part>` (here `poi_generic_label_rank_4:landmarks_3d`), right above it: the layer as the style has it, its `metadata` included (so the legend and apps that read a layer's legend tag also find it on the copy), with `split.layout` and `split.paint` on top. The layer itself gets the filter `["all", <its own filter, if any>, ["!", split.filter]]` (expression filters) and keeps the other features. The copies are no layers of the style: `queryRenderedFeatures` and layer events (`map.on("click", id, …)`) find the moved features under the copy's id.

Why a copy: a paint value with `["global-state", …]` beside a `["get", …]` is data-driven, and MapLibre parses the whole source again on every change of the state (on every degree of tilt for `pitch`, for seconds on a busy map). In the copy, which holds only the landmarks, the fade needs no `["get", …]`: MapLibre evaluates it per frame. Without the transition of `0` each change of the state would fade over the default 300 ms. A layer is split once; a group that splits it again is skipped with a console warning. A copy the style already has (a style taken from `getStyle()` of a map with this control) stays as it is.

The control sets them (and adds the copies) once the buildings source has loaded (without a working API key it answers 403, and the style stays as it is), sets them again after a diffed `setStyle` (which puts the style's values back), and restores the style's own values when the scene goes or the control is removed. Layers the style lacks are skipped. Keep such values out of the style layers themselves: an expression only newer renderers know, like `["global-state", "pitch"]`, makes MapLibre GL JS before 5.5 reject the whole style and maplibre-native drop the layer; in the scene it reaches only maps with this control. Before 0.9.0 the control hid a fixed list of layers instead (option `hideLayers`, removed).

`building_3d.extrusion` lets the `Fill3DLayer` extrude the 2D footprints as well (maplibre-3d-layers ≥ 0.6.0, experimental), so that they get the shading and the fake ambient occlusion of the 3D buildings. The control passes it on as it is; hand the same footprints over by the zoom of the tile, so that none is drawn twice:

```js
building_extruded: { filter: ["all", ["!=", ["get", "extrude"], false], ["<", ["zoom"], 15]], paint },  // native in tiles below z15
building_3d: {
  extrusion: {
    "source-layer": "buildings2d",
    filter: ["all", ["!=", ["get", "extrude"], false], [">=", ["zoom"], 15]],           // three.js from z15
  },
  paint,
},
```

Both filters see the zoom of the tile, not of the map. Don't stop `building_extruded` with `maxzoom` instead: that is the map zoom, and a pitched view at zoom 15+ still loads z13/z14 tiles in the distance, which then get no buildings from either layer. The extruded faces carry `type: "roof" | "wall"`, so a `fill-3d-color` keyed on `type` colours them like the 3D buildings.

### Bridges (`bridges_3d`)

With terrain on, the map drapes a bridge over the ground like any road. `bridges_3d` draws the bridges of the style's roads and railways as generic 3D bridges that span the terrain instead. They are a fallback for the many bridges without a model of their own and follow no real one; a bridge that has a model among the landmarks gets the style's road on the model instead ([Roads on landmarks](#roads-on-landmarks)).

```js
bridges_3d: {
  position: "below-labels",      // as for the other parts
  source: "mtk",                 // the default; a vector source of the style
  "source-layer": "road",        // the default
  types: ["motorway", "railway", "path"], // the kinds to build; all when missing
  tile_zoom: 14,                 // the default: the zoom from which on bridges have decks and piers, see "From afar" below
  colors: { deck: "#d1ccc2", structure: "#f0efeb", steel: "#c3c5c9" }, // replaces the colours below
}
```

- **Kinds**, by `type` / `subtype` of the features with `crossing: "bridge"`: `motorway` (box girder on piers, ramps narrower), `railway` (ballast trough on girders; a round-arched viaduct only where the tiles say `viaduct`, from 10 m above the ground on), `light_rail` (light rail, subway and monorail, always on girders). `trunk`, `primary`, `secondary`, `tertiary`, `minor`, `service` and `track` are girders too, narrower by class. `tram` tracks lie on the deck of the road they run in, `path` (foot, cycle and bridle paths) goes along at the height of a road bridge beside it; both get a bridge of their own elsewhere, a path without piers from 30 m above the ground on. `steps` lead up to a bridge of a path, also those the tiles do not mark as a bridge; over flat ground they tell how high it is, together with the paths that lead up to it. Several flights in a row are one stair, level on its landings. Platforms with `crossing: "bridge"` are level with the track that runs along them within 15 m, and hang beside it; without one, and like raceways and via ferratas, they stay lines on the ground; a new kind is a profile in `src/bridges/types.ts`.
- **Colours**: the decks of all kinds (`deck`), beside and between the style's lines, look like the style's fill layer `road_bridge_area` on the flat map: its colour over the background, at every zoom, whatever the light. `structure` (girders, piers, parapets) has the same colour, but is shaded like the buildings. Without that layer decks are `hsl(45, 5%, 77%)` and the structure `#f0efeb`; `steel` is always `#c3c5c9`. The colours per kind that styles bring (`motorway`, `ramp`, `ballast`, `path`, `rail`) are no longer read.
- **Structure**: where the tiles tell how a bridge is built (`structure`, on the way or on the outline `type: "bridge"` around it; the way's own value wins, except for the vague `viaduct`), it is built like that. `suspension` and `cable-stayed` get towers with cables on the banks of the water below, or where a bridge of that length usually has them, and no piers in between. `truss` gets a truss beside the road, under it from 18 m above the ground on. `arch` and `humpback` stand on flat arches, a road over a deep valley on a single one with columns. `covered` gets a roof, `simple-suspension` hangs between its ends with ropes, `floating` lies on pontoons, `boardwalk` stands on thin posts and `trestle` on dense bents. Decks side by side share their towers, truss, roof or arches. The other values (`beam`, `cantilever`, `clapper`, `movable`, `viaduct`) and bridges without one look as described under the kinds: nothing conspicuous is made up. Only the type is real, the sizes and places are generic. While an end of a long bridge has not been in view, its towers are a guess unless both banks are; once known they stay.
- **Tracks and paths** are the style's own lines, moved onto the deck: with its colours, widths and dashes at every zoom, so a railway is one line as on the ground. Shadows and glows (a `line-blur` of more than half the width) are left out there. Their decks have a fixed width in metres.
- **Roads** are the style's own lines too, and their deck is as wide as the style draws the road, edges and routes included: at zoom 14 a motorway is several times as wide as at zoom 19, on the bridge as on the ground. While the map zooms, the deck, its parapets and the outer faces of its piers and abutments follow in the shader, without a rebuild. Near the camera of a tilted map MapLibre draws the roads on the ground wider than the zoom asks for, if their width depends on the zoom and the kind of road: there a deck gets as wide within the last 30 m. A road the style does not draw keeps the width of its profile in `src/bridges/types.ts`.
- **Ways on one bridge**: roads, railways, trams and paths side by side are a way each in the tiles, but often one bridge. An outline (`type: "bridge"`) around several of them on the same `layer`, up to 24 m from axis to axis, tells that they are; one around each tells that they are not. A bridge without a `layer` counts as on layer 1. Where no outline is mapped, ways are on one bridge if their decks touch for most of their length at about the same height. All of them get the heights of the main way (main roads before railways before small roads before trams and paths; ramps and steps keep theirs), and come back to their own at the ends, no steeper than 6 %. Slabs close the gaps between them, there are no parapets inside, and the main way's piers stand under the whole width. Ways on different layers stay decks of their own.
- **Sidewalks**: a path up to 4 m beside the deck of a road, at about its height, is part of the same bridge. There is no parapet between the two, only on the outer sides, and a slab closes the gap to a road the style draws narrower.
- **Heights** come from the terrain at the abutments, never from under the bridge. Pieces cut by tiles or tags are joined first, a ramp follows the deck it leaves until the two part, and a bridge of a higher `layer` passes over the ones it crosses. Tracks or roads that meet a short way on are on one level instead, whatever their `layer`. A bridge raised for a crossing comes down again gently on both sides, and does not lift the rest of its line. A bridge that runs along under one of a higher `layer`, such as a metro under a road, is its lower deck. At an end on the ground the deck goes on along the road, track or path that continues there, by 8 % of the bridge's length (8 to 40 m, no further than the next junction), and meets the terrain there without a step; where the tiles have nothing that continues, it ends with the bridge. Terrain models round off the edges of cuttings, quays and valleys, so where the ground has fallen already at the end, the deck goes on to the top of that bank, up to about 50 m and past junctions; a road that really slopes down to its bridge keeps its slope. The style's own line leaves the ground where the deck is more than 0.3 m above it; before, the two lie on top of each other and look the same, which closes the joint. There its features turn invisible (`feature-state`), and copies of the layers that draw them show what is left of them. Over a road or track on flat ground a bridge rises gently towards its clearance, over water it stays all but level. Ships get room: over a river or harbour the deck rises with the width of the water, from 80 m on, up to 11 m above it at 160 m and more, as far as the slope from the ends allows. That is what bridges over the Danube have: 8 m for the ships and some 3 m of girder. Lakes, lagoons and the open sea are left out: the tiles do not tell the low causeways there from the high bridges for sea-going ships, which are therefore drawn too low. A bridge that forks, or whose ends have not been in view, keeps that clearance above the lower ground around it all along, a long one without a road below up to 6 m more, and 6 m more if it has a lower deck.
- **Arrows, names and shields** along these roads move onto the decks, with MapLibre GL JS ≥ 6.6 (`symbol-height-offset`); with an older version they stay on the ground. The control copies the style's symbol layers with a `symbol-placement` along lines (source layers `source-layer` and `label-layer`, default `"road_label"`) into `scene3d-bridges_3d:<layer id>`, on a GeoJSON source of its own. Names lie flat on the deck. The names in the tiles do not end at a bridge, so invisible symbols (`scene3d-bridges_3d:blocker`) take up the room on the deck and on the ground below; what the style places there, and is less important than the roads' labels, gives way too.
- **Routes and cycle lanes** that the style draws along a way go over its bridge with it, and only over that one: they are properties of the way in the tiles (`walking_network`, `cycling_network`, `bicycle`), so a route that passes below stays on the ground. Where they are wider than the road, its deck is as wide as they are. Lines from other sources stay on the ground, unless the app marks them: see [Lines of the app on bridges](#lines-of-the-app-on-bridges).
- **From afar**, below map zoom 14 (`tile_zoom`) and in the coarser tiles in the distance of a tilted map, a bridge is only the style's own lines: straight from one end to the other, at least 7 m above the terrain between them, without deck, piers and parapets. That goes for motorways, trunk, primary, secondary and tertiary roads and railways; bridges of other ways stay on the ground there. In a tilted map from zoom 14 on, motorways, trunk and primary roads and railways have their deck in tiles of zoom 13, too. Below zoom 12 the tiles mark only bridges at least 4 px long, so shorter ones stay on the ground. Arrows, names and shields [go with the lines](#names-and-shields-off-the-ground).
- **The style's lines** of the same source layer leave out the bridges drawn in 3D, by a filter on top of their own, only while the map has terrain (expression filters only). So do fills of the bridges' outlines (`type: "bridge"`), which would stay behind on the ground.
- The control reads the tiles MapLibre has loaded and requests none for a bridge. Zoomed in on the middle of a long bridge whose ends have not been in view yet, it therefore does not know their height and draws the deck at the clearance it would need, until the map has shown them once: a high bridge over a wide strait looks lower from there than it is.
- **Piers** keep off the roads, railways and lower decks under a bridge: they move along it to the nearest free place, or are left out where the span allows. Where neither works the pier stands on the road, and the arches of a viaduct do not look at what is below.

### Roads on landmarks

A famous bridge can have a model of its own among the landmarks of the buildings tiles. The model has no carriageway: the control draws the style's own lines (roads, tracks, paths, routes) on its deck, in the style's colours, and builds no generic bridge there. It needs no entry in the scene: it does this whenever the scene draws landmarks (`landmarks_3d` or `building_3d`), with and without terrain, as the models are there without it too.

It reads two things from the source of the roads (`source` of `bridges_3d`, default `mtk`):

- `landmark: 1` on the features of `road` that lie on such a bridge,
- the source layer `landmark_deck`: one feature per deck with `id`, `anchor_lng` / `anchor_lat` (where the model stands), `width` (m), `carries` (`road`, `track`, `path`, separated by commas) and `line`, the middle line as `lng,lat,height;…` with heights (m) above the terrain at the anchor.

Both only add to the tiles. A map without this control, and this control with tiles that have neither, draw the roads as before.

- A road is lifted only where it runs along a deck. Beyond the end it goes on as a generic bridge that meets the deck's height, or comes down to the ground.
- Of decks over each other, a road takes the one that carries its kind; where several do, the OSM `layer` decides.
- The models are in tiles from zoom 15 on. In the distance the map uses coarser ones, there the bridge stays generic.
- Names and shields move onto the deck with terrain only, under the same conditions as on bridges.
- MapLibre drops source layers that no style layer reads from the tiles it cuts for map zooms from 17 on, and keeps the cut tiles. The control therefore adds an invisible layer (`scene3d-landmark_deck`). Added to a map whose tiles have loaded already, it reads the decks from a second source of the same tiles (same id); the browser has them in its cache.

### Lines of the app on bridges

A route or a recorded track that the app adds itself follows the terrain, down into the valley and up again, while the road it is on goes over a bridge or through a tunnel. Mark its layers, and the control draws what runs along a bridge on the deck, above the road, and what goes through a tunnel at the height of the road in there:

```ts
import { ON_BRIDGES_METADATA_KEY } from "@maptoolkit/maplibre-scene3d-control"; // "maptoolkit:on-bridges"

map.addSource("route", { type: "geojson", data: route });
map.addLayer({ id: "route", type: "line", source: "route", metadata: { "maptoolkit:on-bridges": true }, paint: { "line-color": "#d6006c", "line-width": 4 } });
```

The app does nothing else: it changes the data and the style of its layer as before, and the control follows. It works on generic bridges and [on landmarks](#roads-on-landmarks), there also without terrain.

- **Which layers**: `line` layers on a GeoJSON source, without `line-pattern` and `line-gradient` and with an expression filter; others stay on the ground. A `symbol` layer along the line, such as arrows, can be marked as well: its symbols go onto the bridges too, at the distance they have on the ground, but counted anew on each bridge. That takes MapLibre GL JS 6.6; with an older one there are none on the bridges.
- **Which bridge**: the one the line runs along, up to 10 m beside its edge, so a recorded track may wobble; it is moved onto the deck. A line that crosses below a bridge, or follows a street under an elevated road, stays on the ground. It does not leap between decks above each other, but stays on the one it has come up on.
- **How it is drawn**: with the colour, width and dashes of its layer, as the style's lines are, but the parapet in front does not hide it. The rest of the line is a copy on a source of the control, `<layer id>:bridges_3d` right above the layer (and `<layer id>:bridges_3d:raised` for symbols on the decks), which itself turns invisible (`line-opacity`) while a part of it is on a bridge or in a tunnel. `queryRenderedFeatures` still finds it, along its course on the ground. Feature states do not reach the copy.
- **Tunnels**: with terrain on, a line that goes in at one end of a [tunnel](#tunnels-tunnels_3d) and comes out at the other runs through it, at the height of the road, and shines through the ground as the style's lines do there. It has no arrows in there, like the road. A line that crosses above or runs along up there stays on the ground, and so does a recorded track that goes straight on where it had no reception while the tunnel bends away. Metro, light rail and tram tunnels take no lines: they run under streets.

### Tunnels (`tunnels_3d`)

With terrain on, the map drapes a tunnel over the mountain it runs through. `tunnels_3d` takes it from there: a portal where the road runs into a slope, and between the portals the style's own lines at the height of the road, which shine through the ground. In the Summer style a railway tunnel is dashed and a road tunnel a white shimmer, as on the flat map.

```js
tunnels_3d: {
  position: "road_label",        // default: with the trees, else the buildings, so that both cover the lines
  source: "mtk",                 // the default; a vector source of the style
  "source-layer": "road",        // the default
  types: ["motorway", "railway"], // the kinds to build; all when missing
  tile_zoom: 14,                 // the default: the zoom of the tiles from which on all tunnels are built, see "From afar" below
  opacity: 1,                    // of the lines, on top of the style's own; 0 leaves the portals alone
  colors: { portal: "#e4e2dc", mouth: "#5d6170" },
}
```

- **Kinds** are those of the bridges, by the features with `crossing: "tunnel"`.
- **Paths, stairs and service roads** (`path`, `steps`, `service`) run through the ground where the terrain rises more than 3 m over them: a cycleway through a mountain, a subway below the bank of a railway. The others keep the style's lines on the ground. In a city that is nearly all of them, short passages under level streets and through buildings, with nothing to run through. So do corridors inside buildings (`indoor`) and the lanes of a car park (`service: "parking_aisle"`). A passage of a station or a gallery that ends at another tunnel goes on level there.
- **Heights** mirror those of the bridges: at the portals on the terrain, straight in between, and lower only where the ground would not cover the tunnel (7 m for each `layer` below 0). A long tunnel with an end out of view is followed to it beyond the view, in tiles of zoom 12 of the style's source and of zoom 11 of the terrain (a few hundred kB, once for a tunnel, requested as the map would, `transformRequest` included), so that its height does not depend on which tiles have loaded. That holds for motorways, trunk, primary, secondary and tertiary roads and railways where the ground above differs by 20 m or more; in a level city it makes no difference and nothing is requested. The others go on level, and so does one whose end is not to be had there. A crossover or a ramp that ends at another tunnel lies at the height of that one. Where MapLibre leaves out a tile because its ground is out of view, a tunnel goes on below it to where it comes into view again.
- **From afar** the tunnels of motorways, trunk, primary, secondary and tertiary roads and railways run below the terrain at every zoom at which the style draws them, without portals in tiles below zoom 14 (`tile_zoom`). Below zoom 12 the tiles mark only tunnels at least 4 px long, so shorter ones stay on the ground.
- **Portals** stand only where a road or track continues, on the ground or on a bridge that ends right there, and the ground covers the tunnel within 40 m. Where several bridges meet at the mouth there is none, their decks may be higher. An underpass or a metro line under a flat city has none. Nor has one where a street crosses above before the ground covers it.
- **Lines**: every `line` layer of the style on the same source layer that draws the tunnel, with its colour, width, gap, blur, offset and dashes at every zoom. `line-pattern` and `line-gradient` are not drawn. Deep below the ground the lines are as wide on the screen as the style draws them on the ground, however close the map gets.
- On the ground, the style's lines and arrows leave out these tunnels while the map has terrain; arrows, names and shields [go with the lines](#names-and-shields-off-the-ground).
- **Lines of the app**, such as a route, go through the tunnels too once it marks them: see [Lines of the app on bridges](#lines-of-the-app-on-bridges).

### Aerial lifts (`lifts_3d`)

With terrain on, `lifts_3d` draws the style's aerial lifts as ropes that span the terrain, on pylons and with what hangs on them, instead of lines on the ground. It works like `bridges_3d` and only reads the tiles the map has loaded.

```js
lifts_3d: {
  position: "below-labels",      // as for the other parts
  source: "mtk",                 // the default; a vector source of the style
  "source-layer": "road",        // the default
  types: ["cable_car", "gondola", "mixed_lift", "chair_lift", "goods"], // the default
  tile_zoom: 14,                 // the default: lifts in coarser tiles are only lines
  colors: { pylon: "hsl(225, 5%, 62%)", rope: "hsl(225, 5%, 45%)", cabin: "hsl(225, 6%, 42%)", window: "hsl(210, 12%, 84%)", chair: "hsl(225, 10%, 38%)" },
}
```

- **Kinds**, by the `subtype` of the features with `type: "aerialway"`: `cable_car` (lattice towers far apart, two large cabins), `gondola`, `mixed_lift` (cabins and chairs), `chair_lift` and `goods` (one rope, a crate). The drag lifts `drag_lift`, `t-bar`, `platter` and `j-bar` are only built when `types` names them: the styles show them with the pistes.
- **Pylons are generic.** The tiles have no positions for them, so they stand where the terrain asks for them: as far apart as the kind allows while the ropes clear the ground, never in water. They do not look at roads and buildings.
- **From afar**, in tiles below zoom 14 (`tile_zoom`), a lift is only the style's own lines, from station to station over the terrain, without pylons, ropes and cabins. They begin wherever the style shows the lift; the tiles have lifts from zoom 11 on. A lift that reaches into a tile from zoom 14 on is built all along.
- A lift keeps its pylons when only a part of it is loaded any more. Below zoom 17 ropes, pylons and cabins are drawn thicker than they are built, so that a lift can still be made out.

MapLibre ignores a diffed `setStyle` that changes nothing but the metadata. A scene that changes on its own, with the rest of the style unchanged, therefore never reaches the control that way: pass it with `setScene()` or use `setStyle` with `diff: false`.

### Names and shields off the ground

With terrain, MapLibre puts the symbols along a line onto the ground, even if the line runs through the mountain below. The names, shields and arrows of tunnels, of bridges without decks and of lifts therefore sit on their lines instead: at the same height, on the flat map and on a globe, those of tunnels visible through the ground. The road on both sides keeps its own, and so do streets above a tunnel.

- The control copies the style's symbol layers with a `symbol-placement` along lines (source layers `road` and `road_label`) into `scene3d-line_labels:<tunnels|bridges|lifts>:<layer id>`, and the ground's part of names that go on beyond a tunnel into `scene3d-ground_names:<layer id>`. The names in the tiles get invisible by a feature state (`text-opacity`, `icon-opacity`).
- Below map zoom 15 they stay on the ground over tunnels and bridges that are shorter than 100 m and less than 12 m from the ground: that is a few pixels there, and a street's name need not end at every underpass.
- MapLibre GL JS ≥ 6.6 is needed. Text along lines knows no height there, so the control answers `terrain.getElevation` for its own tiles, and it blends the projection of such text between zoom 11 and 12 on a globe, where MapLibre has all names along lines beside their roads and rivers once there is terrain. If a version of MapLibre has these inner parts no more, the names are on the ground.

### Lines without models

`models: false` on `bridges_3d`, `tunnels_3d` or `lifts_3d` leaves out decks, piers, portals, pylons and cabins. What remains are the style's own lines at the same heights: a bridge spans the valley, a tunnel shines through the mountain, a lift runs from pylon to pylon, all as wide and coloured as on the flat map. Lifts turn to the viewer, so that they do not vanish when seen from the side.

A style that has nothing in 3D (no buildings, landmarks, bridges, tunnels or lifts in its scene, or no scene at all) gets this by itself while the map has terrain, from its source `mtk`. The control needs no API key and no 3D library for it, and `getScene()` stays `null`. Switch it off with the option `linesOverTerrain: false`; a scene of `null` or `setEnabled(false)` show nothing either.

## Requirements

- **Create the map with `canvasContextAttributes: { antialias: true }`.** MapLibre leaves multisampling off; without it the buildings and trees render with hard, pixelated edges, and the far trees lose their soft leaf edges (alpha to coverage). The control cannot switch it on itself, since the WebGL context exists before the control is added; it warns once in the console when it finds a context without multisampling. Multisampling costs GPU on every frame, which is why MapLibre's default is off.

- MapLibre GL JS ≥ 6 (peer dependency). `@maptoolkit/maplibre-3d-layers` and three.js ≥ 0.160 come with the control.
- A Maptoolkit API key with access to the buildings source.
- A style with a scene, or a scene passed with `scene`. Vegetation also needs the style's `mtk` source.

## Styling

```css
.maplibre-scene3d-control {
  --scene3d-control-color: #333;
  --scene3d-control-color-active: #0074d9;
}
```

## Development

```bash
npm install
npm run dev        # demo on http://localhost:5173 (demo/index.html, scene in demo/public/scene.json)
npm test
npm run lint
npm run typecheck
npm run build
```

Releases go through changesets: a merge to `main` with a changeset opens "Version Packages", and merging that publishes. A release of `@maptoolkit/maplibre-3d-layers` needs no hand: [`bump-maptoolkit-packages.yml`](.github/workflows/bump-maptoolkit-packages.yml) opens a PR that raises the bundled version and versions the control in one go (same bump level as the library), merges it once CI is green, and the merge publishes the control and notifies its consumers.

## License

BSD-3-Clause
