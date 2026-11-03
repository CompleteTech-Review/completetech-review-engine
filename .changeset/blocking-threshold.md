---
'@ctr/core': minor
'@ctr/review': patch
---

Make `static_tool` the hard blocking floor: `model_inferred` findings never block a
merge, even if a caller passes a relaxed policy. `static_tool`, `test_reproduced` and
`runtime_verified` remain the only blocking evidence levels; a failed required tool
still blocks through the agent decision.
