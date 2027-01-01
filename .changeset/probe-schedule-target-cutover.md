---
'@ctr/model-registry': patch
---

Add an internal probe schedule target cutover controller that validates replacements before stopping the active schedule, awaits tracked completion, serializes concurrent changes, and prevents queued restarts after shutdown.
