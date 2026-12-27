---
"@maptoolkit/maplibre-scene3d-control": patch
---

Bridges, tunnels and lifts cost less while the map moves and loads, and look the same. Their layers share what they read from the tiles and cut every line only once, so the check that follows every new tile takes about half the time. Bridges and tunnels are rebuilt in short steps between which the map draws and answers: a rebuild no longer holds the map for its whole length, the longest stop is about a tenth of what it was.
