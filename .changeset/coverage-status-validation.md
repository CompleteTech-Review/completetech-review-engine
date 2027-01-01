---
'@ctr/planner': patch
---

Validate that coverage requirement statuses are strictly `decided` or `proposed` before computing plan coverage summaries, rejecting malformed values consistently without exposing requirement text.
