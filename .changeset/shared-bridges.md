---
"@maptoolkit/maplibre-scene3d-control": minor
---

Roads, railways, trams and paths that run side by side on one bridge are drawn as one bridge, no longer as one each. An outline around them in the tiles (`type: "bridge"`, OSM's `man_made=bridge`) tells that they belong together, one around each that they do not; where nobody mapped an outline, decks that touch are one. They share one height, a deck without parapets or gaps between them, and piers under the whole width.
