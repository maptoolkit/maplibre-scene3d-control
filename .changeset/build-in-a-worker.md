---
"@maptoolkit/maplibre-scene3d-control": minor
---

Bridges, tunnels and aerial lifts are built in a Web Worker: the map no longer stutters while they are, above all on phones. What is drawn stays the same. Where the page allows no worker, or with the new option `worker: false`, the control builds them on the map's thread as before. The models take less than half the memory on the graphics card.
