---
'@ctr/review': patch
---

Capture Balanced and Adversarial smoke handler methods before execution while
preserving receiver semantics and existing branch and error contracts, preventing
cross-invocation callback replacement when concurrent runs share a handlers object.
