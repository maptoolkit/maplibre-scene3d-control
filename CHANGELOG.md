# @maptoolkit/maplibre-scene3d-control

## 0.21.0

### Minor Changes

- e185677: Long tunnels no longer jump while the map moves and loads: one with its ends out of view is followed to them in a few coarse tiles beyond the view, instead of lying below the lowest ground that happens to have loaded. A crossover or ramp that ends at another tunnel lies at its height, not on the ground above. Names and shields move onto their lines while tiles still load, no longer only after the last one. New: `whenIdle()` resolves once all of that is on the map, for pictures and recordings.

### Patch Changes

- 671cd71: Draw the roads and tracks on bridges, the lines of tunnels and the cables of lifts as soon as their tile is there, ahead of piers, decks and portals, so that the road network has no gaps while the map moves. A result of the worker that the map no longer matches is asked for again instead of being dropped.

## 0.20.1

### Patch Changes

- 1af8806: Draw deep tunnels as wide on the screen as the style's `line-width` says at every zoom, instead of thinner and thinner the closer the map gets, and without a gap below a tile that MapLibre leaves out because its ground is out of view.

## 0.20.0

### Minor Changes

- 3050a4a: Names, shields and arrows of tunnels, of bridges from afar and of lifts sit on their lines instead of on the terrain above or below. On a globe with terrain, all names along lines are where they belong between zoom 11 and 12 as well.

### Patch Changes

- 1759c4e: Names and shields also go down with short tunnels and up with short bridges from afar where that is more than a few pixels, and they cost much less while the map moves.

## 0.19.0

### Minor Changes

- ae876f1: Aerial lifts leave the ground below map zoom 14 as well: from afar they are the style's own lines, over the terrain from station to station.
- f4dc28a: On a globe (`projection: globe`) tunnels run below the terrain and bridges above it below map zoom 12 as well, as on the flat map.

### Patch Changes

- f4dc28a: Tunnels are visible while the heights of the terrain are still loading, instead of vanishing until then.

## 0.18.1

### Patch Changes

- 1afe20c: Bridges, tunnels, lifts and the lines on them are drawn only where they are in view. Before, each frame drew all of those in the tiles around, in the middle of a city often a hundred times as many as the screen shows.

## 0.18.0

### Minor Changes

- 74d3621: Bridges, tunnels and aerial lifts are built in a Web Worker: the map no longer stutters while they are, above all on phones. What is drawn stays the same. Where the page allows no worker, or with the new option `worker: false`, the control builds them on the map's thread as before. The models take less than half the memory on the graphics card.
- 8b42c57: Long tunnels lie below the terrain and long bridges above it at small zooms as well, no longer only from zoom 14 on. Below map zoom 14 bridges are the style's lines at the height of the bridge, without decks, piers and parapets, which are built from zoom 14 on (`tile_zoom`); those of motorways, trunk and primary roads and railways began at zoom 13 before. On a map with `projection: "globe"` both begin at zoom 12.

### Patch Changes

- Bundles @maptoolkit/maplibre-3d-layers 0.9.1.
- bce5962: While the map moves, the ground is drawn anew about half as often. With terrain, MapLibre keeps the ground as textures and draws them anew for every tile of any source: also for the 3D buildings and the names on the decks, which are not on the ground, and for each tile of the lines around the ends of bridges. The first no longer count, and the lines are renewed once, when all of them are there.

## 0.17.0

### Minor Changes

- 7fb6de4: The decks of all kinds of bridges have the same colour. Styles bring colours per kind of way in `bridges_3d.colors` (`motorway`, `ramp`, `path`), which left paths darker than railways; these and `ballast` are no longer read. `bridges_3d.colors.deck` sets one colour for all decks, by default it is still that of the style's layer `road_bridge_area`.
- b8c704a: Tunnels of paths, stairs and service roads run through the ground as well, wherever the terrain rises more than 3 m over them: a cycleway through a mountain, a subway below the bank of a railway. The short passages under level streets, through buildings and in stations stay on the ground, also with `types: ["path"]` and in a style without anything in 3D, where all paths went below before.
- 12ac8b6: A tunnel that begins right at the end of a bridge gets its portal as well, as at the Landwasser viaduct or along the motorways of Liguria: at the height of the deck, which leads into it. Where only a short piece of ground lies between a bridge and a tunnel, the portal no longer stands below the end of the deck, and the deck goes on all the way to it.

### Patch Changes

- a51a874: Parapets, and the deck between the ways of one bridge:

  - Two ways in one outline have a deck between them up to a gap of 16 m, no longer depending on where the map's centre is. Bridges farther apart have their parapets.
  - That deck goes on to the abutment where the outline is drawn a little short.
  - A parapet stays where a branch only begins on the deck or a way ends at it: a switch on a viaduct has its parapets on both sides.
  - No parapet of a path stands across a road on the ground, and a path beside a road's deck stays above a rise of the terrain.

- f05e21a: Ends and heights of bridges:

  - A path no longer starts high in the air after the map has moved: a height remembered from another view does not lift its end off the ground.
  - A path beside a road's bridge no longer rises to another road that passes above its end.
  - A ramp stays above the bridge it crosses where the edge of a tile cuts it right there.
  - Two bridges with only a few metres of ground between them go straight on instead of dipping to the ground.
  - A small road that goes on as a path reaches the top of the bank too, and no end lies in an underpass behind the bridge.
  - Stairs that lead up to the middle of a footbridge reach its deck.
  - A footbridge that leads into the upper floor of a building stays up there.
  - The deck beyond a bridge stops before a road that crosses or joins at about the same height, a link road's before its main road, and the deck of tram tracks goes no farther than that of the road they run in.
  - The flights of a stair tower go up one after the other instead of all to the same height.
  - A bridge that goes on as a tunnel above the ground, such as a monorail through a terminal, stays up at that end.

- dbdc4b6: Names on bridges keep clear of other decks: those of a deck that lies under another one move aside or are left out instead of showing on top of the upper deck, and the name of a street that a low deck crosses no longer shows on that deck.
- 0187d02: Fix portals of tunnels that stood on a street crossing above.

## 0.16.0

### Minor Changes

- 4c84f83: Lines of the app, such as a route or a recorded track, go over the bridges with the road they are on, generic ones and landmarks. The app marks their layers with `metadata: { "maptoolkit:on-bridges": true }` (`ON_BRIDGES_METADATA_KEY`); the control draws what runs along a deck on top of it and leaves the rest on the ground. Symbols along a marked line, such as arrows, go along (MapLibre GL JS 6.6 and later). With terrain, marked lines also go through the tunnels at the height of the road, instead of over the mountain. Lines that are not marked stay on the terrain as before.

## 0.15.0

### Minor Changes

- f523a40: The decks of generic bridges, beside and between the style's lines, have the colour that the style's layer `road_bridge_area` has on the flat map, and the light no longer changes it. What carries the decks takes the same colour, shaded as before. Without that layer decks are `hsl(45, 5%, 77%)`. `bridges_3d.colors` still replaces both.
- 71dd940: Roads, railways, trams and paths that run side by side on one bridge are drawn as one bridge, no longer as one each. An outline around them in the tiles (`type: "bridge"`, OSM's `man_made=bridge`) tells that they belong together, one around each that they do not; where nobody mapped an outline, decks that touch are one. They share one height, a deck without parapets or gaps between them, and piers under the whole width.

### Patch Changes

- 1d89782: Bridges keep sensible heights in knots and at gorges. Decks that cross and are joined no longer lift each other round after round, stairs no longer drag the paths below them up, and a bridge whose end lies in the wall of a gorge goes on to its edge and is level. A path that comes from under a road stays below it instead of climbing onto its deck, one that runs on a deck stays there where a piece of it has no tag, and it leaves the deck without a jump. A road whose ends are out of view passes over the path below it. Pieces of a metre at the edge of a tile no longer leave a gap.
- 1c42dd9: Monorails and suspension railways are bridges now, like light rail. Bridges are complete sooner after a zoom: on a map at rest the next rebuild no longer waits for a multiple of the last one. At a fork a deck goes on along its own road, not along the link road that leaves it. A deck no longer takes the colour of a road that crosses it, which left white rectangles on motorways, and tracks that a tile cuts side by side stay lines of their own.
- 4d62cf4: Bridges are built faster: decks side by side, water below and the course of a deck are each looked at only once, and much less is made to be thrown away. They look exactly the same.
- c695ca3: Bridges: footbridges with stairs in many short flights are whole. Flights and landings of a metre or two were taken for one point, which tore gaps into the stairs and bent their ends; they are now one stair per side, level on its landings. The deck rises only as high as the ways up to it allow, so no flight or path at its end drops like a cliff, a short path at its side leads into the building beside it, and no pier stands in a canal where the stairs meet a short deck.
- f70b24f: A bridge of a road gets wider towards an end where MapLibre draws the road on the ground wider: near the camera of a tilted map it takes widths that depend on the kind of road for a higher zoom. Platforms on a bridge are at the height of the track beside them, if there is one all along; the others stay on the ground.
- 855c11e: Bridges: a high railway bridge stands on the round arches of a viaduct only where the tiles say so (`structure: "viaduct"`). Without a type it is a plain girder on piers, like every other bridge.
- 97ea02c: Bridges over wide rivers and harbours stand high enough for ships: 11 m above the water from 160 m of width on, less over narrower ones, as far as the slope from their ends allows. The height depends on the water below and not on how much of the bridge has loaded, so it stays when the map moves.
- 7328f48: Roads and tracks beside a bridge no longer go missing after the map has moved. From zoom 16 on, MapLibre keeps its picture of the terrain's surface when a GeoJSON source gets new data; the control now has it drawn anew when its lines on the ground have changed.

## 0.14.0

### Minor Changes

- d7c62f7: Bridges are built after their type where the tiles tell it (`structure` on the layer `road`): suspension and cable-stayed bridges with towers and cables, trusses, arches, covered bridges, rope bridges, floating bridges, boardwalks and trestles. Bridges without a type look as before. New colour `steel` in `bridges_3d.colors`.
- d7c62f7: Bridges with a landmark model carry the style's road: where the tiles mark a road with `landmark: 1` and tell the deck's course and height (source layer `landmark_deck`), its lines lie on the model, with and without terrain, instead of a generic bridge. Before, such a road stayed on the ground under the model.

### Patch Changes

- 69e8100: Bridges: calmer heights along long bridges and through junctions, and no missing parts. Tracks and roads that meet no longer raise each other because their pieces carry different layers. Every bridge keeps clear of the ground and the water, also where it forks or its ends have not been in view, and no deck is drawn below the water, where the railway of the Öresund bridge had vanished. Motorways, trunk and primary roads and railways are built from tiles one zoom coarser as well, so that a long bridge no longer ends in the distance.
- f5002d5: Bridges, tunnels and lifts cost less while the map moves and loads, and look the same. Their layers share what they read from the tiles and cut every line only once, so the check that follows every new tile takes about half the time. Bridges and tunnels are rebuilt in short steps between which the map draws and answers: a rebuild no longer holds the map for its whole length, the longest stop is about a tenth of what it was.

## 0.13.1

### Patch Changes

- ce9251a: Bridges: the deck of a road is as wide as the style draws the road on the ground, at every zoom and with its edges, instead of a fixed width in metres. The deck and the line on the ground now overlap where they meet, which closes the gaps at the ends of the bridges.
- 9d492b8: Bridges: no parapets between a road and the paths right beside it, and no gap; the outer sides keep theirs.

## 0.13.0

### Minor Changes

- Bundles @maptoolkit/maplibre-3d-layers 0.9.0.

### Patch Changes

- dbf734e: Hiking and cycling routes and cycle lanes of the style go over the decks of road bridges, where they vanished before.
- e1be0d4: Bridges: where a deck goes on beyond the bridge up to the top of the bank, the road or track no longer shows a second time on the slope below. The same for roads that climbed the slope above a tunnel's mouth in the mode without 3D models. Tracks that meet at a switch right at the end of a bridge now go on level as well.

## 0.12.0

### Minor Changes

- 174688c: `bridges_3d`: arrows, street names and shields of the style lie on the decks of the 3D bridges instead of on the ground below (MapLibre GL JS 6.6 or newer; with an older one nothing changes). `bridges_3d["label-layer"]` names the source layer of the names, default `road_label`.
- a261b8d: `bridges_3d`: decks are level with the road at their ends. Where the terrain has already fallen at the end of a bridge, the deck goes on to the top of the bank instead of starting at its foot, and bridges over water no longer rise in a hump.
- 8e3e612: `models: false` on `bridges_3d`, `tunnels_3d` and `lifts_3d` draws only the style's own lines over and under the terrain. On terrain, a style with nothing in 3D now gets that by itself; the option `linesOverTerrain: false` keeps its bridges, tunnels and lifts on the ground.
- 7d776d3: `bridges_3d`: tracks and paths on the decks are the style's own lines, so a railway is one line instead of two rails. `colors.rail` is no longer read. The 3D library is only loaded for scenes with buildings, landmarks or vegetation, no longer for one with nothing but bridges, tunnels or lifts. The outline of a bridge no longer stays behind on the ground as a pale strip.
- 8796ebb: New scene entry `tunnels_3d`: with terrain on, tunnels run through the mountain instead of over it, with a portal where the road enters the slope. In between the style's own lines shine through the ground, a railway dashed and a road as a white shimmer in the Summer style.

### Patch Changes

- 8e3e612: The cabins of aerial lifts are dark grey with a light band of windows instead of red. `lifts_3d.colors` takes the colour of the band as `window`.

## 0.11.0

### Minor Changes

- e266774: `lifts_3d` in the scene: with terrain on, the control draws the style's aerial lifts as ropes on generic pylons, with cabins or chairs by the kind of lift, instead of lines on the ground. Scenes without the entry stay as they are.
- 6dd390d: `bridges_3d` in the scene: with terrain on, the control draws the bridges of railways, trams, roads and paths as generic 3D bridges that span the terrain, with piers, arches, parapets and ramps, instead of the style's lines on the ground. It builds them from the tiles the style has loaded; scenes without the entry stay as they are.

## 0.10.2

### Patch Changes

- Bundles @maptoolkit/maplibre-3d-layers 0.8.1.

## 0.10.1

### Patch Changes

- 66c1d54: A copy that `split` adds keeps the `metadata` of its layer. 0.10.0 left it out to keep the legend from listing the layer twice, but the legend groups by the tag's entry, not by layer: without the tag the moved features (the labels inside a landmark) no longer counted for the legend, so a kind whose only label in view sits inside a landmark lost its row, and apps that name a tapped label's kind from its layer's legend tag (JAM) found none on the copy.

## 0.10.0

### Minor Changes

- bfdd814: `split` in a `style_layers` group: the features `split.filter` picks move out of each layer the group names into a copy of the layer, `<layer id>:<part>` right above it, with `split.layout` / `split.paint` on top of the layer's own values; the layer keeps the other features (`["all", <own filter>, ["!", split.filter]]`). The control adds the copies once the buildings source has loaded, adds them again from the new layers after a diffed `setStyle`, and removes them and puts the layers' own filters back when the scene goes. style-family-js uses it for the labels inside a landmark: in the copy their fade reads `["global-state", "pitch"]` without `["get", "landmark"]`, so MapLibre no longer parses the whole source again on every degree of tilt. A control before 0.10.0 ignores `split`: those labels then do not fade.

## 0.9.0

### Minor Changes

- 1fdf606: Style layers named by the scene: `building_extruded`, `building_3d` and `landmarks_3d` can carry `style_layers`, a list of groups `{ layers, layout?, paint? }`, one value for several style layers. The control sets them once the buildings source has loaded, sets them again after a diffed `setStyle`, and puts the style's own values back when the scene goes. style-family-js 2.9.0 hides the style's own 3D buildings that way and fades the labels inside a landmark as the map tilts (an expression with `["global-state", "pitch"]`, which must not sit in the style layers themselves: older renderers reject it).

  **Breaking:** the option `hideLayers` and its fixed list of layer ids are gone; a scene names the layers to hide in `style_layers`. `style_layers` is not passed on to the layers the control adds.

## 0.8.0

### Minor Changes

- 69826dc: New names for the building entries of a scene: `lod1` is now `building_extruded`, `fill3d` is `building_3d` and `landmarks` is `landmarks_3d` (style-family-js 2.7.0). The control still reads a scene with the old names, as the new ones; where a scene has both, the new name wins. Its layers on the map follow the new names: `scene3d-building_extruded`, `scene3d-building_3d`, `scene3d-landmarks_3d` (were `scene3d-lod1`, `scene3d-fill3d`, `scene3d-landmarks`). `getScene()` and the `scene.change` event give the scene with the new names.

  `hideLayers` now also hides the style's own 3D buildings under their new ids, `building_extruded` and `building_extruded_multicolored`, as well as `building_3d` and `building_3d_multicolored`.

## 0.7.0

### Minor Changes

- Bundles @maptoolkit/maplibre-3d-layers 0.8.0.

## 0.6.1

### Patch Changes

- Bundles @maptoolkit/maplibre-3d-layers 0.7.1.

## 0.6.0

### Minor Changes

- Bundles @maptoolkit/maplibre-3d-layers 0.7.0.

### Patch Changes

- ab39c09: The 3D layers stay when the terrain is switched on, off or changed (another source, another exaggeration): the buildings and trees no longer disappear and load again, they move onto the new heights. `@maptoolkit/maplibre-3d-layers` 0.7.0 does that itself; the control used to remove and add the layers for it.

## 0.5.2

### Patch Changes

- Bundles @maptoolkit/maplibre-3d-layers 0.6.1.

## 0.5.1

### Patch Changes

- f11229a: Scene format: `fill3d.extrusion` is part of the scene's type and documented. It lets the `Fill3DLayer` extrude the 2D footprints too (maplibre-3d-layers ≥ 0.6.0), so that the OSM buildings without a roof shape get the shading and the fake ambient occlusion of the 3D buildings; `lod1` hands them over by zoom. The control already passed the entry on unchanged, so scenes that carry it work with 0.5.0 as well.

## 0.5.0

### Minor Changes

- af1f657: Landmarks as a layer of their own: a scene's new `landmarks` entry (`position`, `filter`, `paint`) draws the landmarks in the buildings tiles (source layer `buildings3d`, features with `source: "landmark"`) with a second `Fill3DLayer`, with its own paint and its own place among the style's layers. `fill3d` then leaves those features out. A scene without the entry is drawn as before.

## 0.4.0

### Minor Changes

- Bundles @maptoolkit/maplibre-3d-layers 0.6.0.

## 0.3.3

### Patch Changes

- 2863f86: Warn once in the console when the map's WebGL context has no multisampling (`canvasContextAttributes: { antialias: true }`): without it the buildings and trees render with pixelated edges, and the control cannot switch it on itself.

## 0.3.2

### Patch Changes

- Bundles @maptoolkit/maplibre-3d-layers 0.5.6.

## 0.3.1

### Patch Changes

- Bundles @maptoolkit/maplibre-3d-layers 0.5.5.

## 0.3.0

### Minor Changes

- a4beb5c: The 3D library comes with the control. `@maptoolkit/maplibre-3d-layers` and three.js are dependencies now instead of peer dependencies, so `npm install @maptoolkit/maplibre-scene3d-control maplibre-gl` is all an app installs. Without a bundler, load the new standalone build `dist/maplibre-scene3d-control.standalone.js` (export `./standalone`): it loads the bundled `maplibre-3d-layers-<version>.standalone.mjs` next to it, so no `library` option is needed. Existing setups that pass `library` keep working.

## 0.2.0

### Minor Changes

- 17b8697: `position` can name a style layer: the scene layer goes right below it (e.g. `position: "water_waterway_label_rank_4"`), so a style decides which of its symbol layers draw over the 3D buildings and trees. A layer id the style lacks falls back to under the labels, with a warning.

## 0.1.2

### Patch Changes

- ff58a0e: A scene without buildings (trees only) no longer adds the buildings source, so it costs no TileJSON request and logs no 403 when the app has no key for it.
- ff58a0e: The 3D layers are rebuilt on a real terrain change only (source or exaggeration), not on every `terrain` event: MapLibre fires one for every `setTerrain`, also with the same options, and an app that re-applies its terrain after each style update kept the glTF models loading for good.

## 0.1.1

### Patch Changes

- 022e196: A diffed `setStyle` no longer rebuilds the whole scene: when the scene in the new style is the same, the control only puts back the source and native layers the diff dropped and keeps the 3D layers. A diffed `setStyle` that brings a scene, changes it or takes it away now rebuilds or removes it (before, a scene arriving by diff was not built). Handles MapLibre 6, which fires `style.load` after a diffed `setStyle` too. `setScene()` with the same scene again keeps the layers.

## 0.1.0

### Minor Changes

- 67223b1: First release: `Scene3dControl` builds the 3D scene a Maptoolkit style names in `metadata["maptoolkit:scene3d"]` (3D buildings and glTF vegetation via `@maptoolkit/maplibre-3d-layers`), keeps the tilt in the global state `pitch`, places the layers under the style's labels, rebuilds them after style and terrain changes and loads the 3D library only from `minzoom`.
