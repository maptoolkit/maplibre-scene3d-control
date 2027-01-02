---
"@maptoolkit/maplibre-scene3d-control": minor
---

Long tunnels no longer jump while the map moves and loads: one with its ends out of view is followed to them in a few coarse tiles beyond the view, instead of lying below the lowest ground that happens to have loaded. A crossover or ramp that ends at another tunnel lies at its height, not on the ground above. Names and shields move onto their lines while tiles still load, no longer only after the last one. New: `whenIdle()` resolves once all of that is on the map, for pictures and recordings.
