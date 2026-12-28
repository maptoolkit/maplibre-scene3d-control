---
"@maptoolkit/maplibre-scene3d-control": patch
---

Roads and tracks beside a bridge no longer go missing after the map has moved. From zoom 16 on, MapLibre keeps its picture of the terrain's surface when a GeoJSON source gets new data; the control now has it drawn anew when its lines on the ground have changed.
