---
'@ctr/review': patch
---

Capture file and specification inputs once before worker admission in `extractAnchors` and `validateAnchorFiles` so validation, line counts, and worker dispatch observe the same bounded dense arrays.
