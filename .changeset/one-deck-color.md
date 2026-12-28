---
"@maptoolkit/maplibre-scene3d-control": minor
---

The decks of all kinds of bridges have the same colour. Styles bring colours per kind of way in `bridges_3d.colors` (`motorway`, `ramp`, `path`), which left paths darker than railways; these and `ballast` are no longer read. `bridges_3d.colors.deck` sets one colour for all decks, by default it is still that of the style's layer `road_bridge_area`.
