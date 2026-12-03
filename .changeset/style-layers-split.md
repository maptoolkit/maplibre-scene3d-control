---
"@maptoolkit/maplibre-scene3d-control": minor
---

`split` in a `style_layers` group: the features `split.filter` picks move out of each layer the group names into a copy of the layer, `<layer id>:<part>` right above it, with `split.layout` / `split.paint` on top of the layer's own values; the layer keeps the other features (`["all", <own filter>, ["!", split.filter]]`). The control adds the copies once the buildings source has loaded, adds them again from the new layers after a diffed `setStyle`, and removes them and puts the layers' own filters back when the scene goes. style-family-js uses it for the labels inside a landmark: in the copy their fade reads `["global-state", "pitch"]` without `["get", "landmark"]`, so MapLibre no longer parses the whole source again on every degree of tilt. A control before 0.10.0 ignores `split`: those labels then do not fade.
