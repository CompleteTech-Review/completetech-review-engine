---
'@ctr/evidence': patch
---

Add offline evidence for terminal errors that become retryable through explicit wrapper translations. Conflicting or unknown terminal origin classifications now produce incomplete evidence.
Bound translation traversal and report incomplete evidence when the limit is reached.
