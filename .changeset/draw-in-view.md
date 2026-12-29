---
"@maptoolkit/maplibre-scene3d-control": patch
---

Bridges, tunnels, lifts and the lines on them are drawn only where they are in view. Before, each frame drew all of those in the tiles around, in the middle of a city often a hundred times as many as the screen shows.
