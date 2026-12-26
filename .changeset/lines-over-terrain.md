---
"@maptoolkit/maplibre-scene3d-control": minor
---

`models: false` on `bridges_3d`, `tunnels_3d` and `lifts_3d` draws only the style's own lines over and under the terrain. On terrain, a style with nothing in 3D now gets that by itself; the option `linesOverTerrain: false` keeps its bridges, tunnels and lifts on the ground.
