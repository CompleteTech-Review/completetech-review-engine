---
'@ctr/evidence': patch
---

Add an internal offline helper that finds retained rendered `v1` ConfigMaps whose previous `immutable: true` flag blocks in-place `data`/`binaryData` updates or attempts to remove immutability, without emitting payload values and assigning `static_tool` only when observations are complete and comparable.
