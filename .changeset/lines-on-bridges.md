---
"@maptoolkit/maplibre-scene3d-control": minor
---

Lines of the app, such as a route or a recorded track, go over the bridges with the road they are on, generic ones and landmarks. The app marks their layers with `metadata: { "maptoolkit:on-bridges": true }` (`ON_BRIDGES_METADATA_KEY`); the control draws what runs along a deck on top of it and leaves the rest on the ground. Symbols along a marked line, such as arrows, go along (MapLibre GL JS 6.6 and later). With terrain, marked lines also go through the tunnels at the height of the road, instead of over the mountain. Lines that are not marked stay on the terrain as before.
