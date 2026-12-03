---
"@maptoolkit/maplibre-scene3d-control": patch
---

A copy that `split` adds keeps the `metadata` of its layer. 0.10.0 left it out to keep the legend from listing the layer twice, but the legend groups by the tag's entry, not by layer: without the tag the moved features (the labels inside a landmark) no longer counted for the legend, so a kind whose only label in view sits inside a landmark lost its row, and apps that name a tapped label's kind from its layer's legend tag (JAM) found none on the copy.
