---
'@ctr/core': patch
---

Deduplicate findings that share a fingerprint before evaluation. The canonical finding is
the group member that blocks under the active policy, if any; otherwise the strongest by
severity, evidence, confidence and ID. Every vote is retained and remapped to the
canonical finding, so disagreements stay visible and input order is deterministic.
