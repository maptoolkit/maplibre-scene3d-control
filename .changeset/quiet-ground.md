---
"@maptoolkit/maplibre-scene3d-control": patch
---

While the map moves, the ground is drawn anew about half as often. With terrain, MapLibre keeps the ground as textures and draws them anew for every tile of any source: also for the 3D buildings and the names on the decks, which are not on the ground, and for each tile of the lines around the ends of bridges. The first no longer count, and the lines are renewed once, when all of them are there.
