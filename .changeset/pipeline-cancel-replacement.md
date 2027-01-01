---
'@ctr/evidence': patch
---

Add internal `assessPipelineCancelReplacements` helper to identify expected workflows with cancelled runs lacking an observed successful replacement via explicit caller-confirmed links, bounded per-workflow chain traversal, and deterministic static-context outcomes.
