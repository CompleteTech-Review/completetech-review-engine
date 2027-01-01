---
'@ctr/web': patch
---

Bind the offline finding detail preview to the core `FindingSchema` contract and exact reviewed commit SHA via a typed projection (`projectFindingDetail`). Distinguish static and model-inferred evidence from test-reproduced and runtime-verified evidence, render absent line numbers cleanly, and show unavailable states for ambiguous, mismatched-head, or mismatched-evidence records while preserving stale/partial warnings and plain-text escaping.
