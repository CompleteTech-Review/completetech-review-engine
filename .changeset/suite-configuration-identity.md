---
'@ctr/web': patch
---

Preserve validated `configurationDigests` per evaluation group in the quality
suite preview parser, key rows by full group identity (`corpusDigest` plus
sorted `configurationDigests`), and distinguish groups in accessible and visible
text even when shortened prefixes coincide. Keep legacy synthetic single-group
summaries without configuration data readable without guessing a preset or model.
