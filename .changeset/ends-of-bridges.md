---
"@maptoolkit/maplibre-scene3d-control": patch
---

Ends and heights of bridges:

- A path no longer starts high in the air after the map has moved: a height remembered from another view does not lift its end off the ground.
- A path beside a road's bridge no longer rises to another road that passes above its end.
- A ramp stays above the bridge it crosses where the edge of a tile cuts it right there.
- Two bridges with only a few metres of ground between them go straight on instead of dipping to the ground.
- A small road that goes on as a path reaches the top of the bank too, and no end lies in an underpass behind the bridge.
- Stairs that lead up to the middle of a footbridge reach its deck.
- A footbridge that leads into the upper floor of a building stays up there.
- The deck beyond a bridge stops before a road that crosses or joins at about the same height, a link road's before its main road, and the deck of tram tracks goes no farther than that of the road they run in.
- The flights of a stair tower go up one after the other instead of all to the same height.
- A bridge that goes on as a tunnel above the ground, such as a monorail through a terminal, stays up at that end.
