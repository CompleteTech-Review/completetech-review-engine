---
'@ctr/review': patch
---

Preserve opaque nonblank `evidenceRef` values byte for byte in ScaleArchitect, ModelGuard, and DataGuard CI evidence projections. Reject whitespace-only references, enforce the 200-character limit on the supplied string without trimming, and deduplicate supporting references only on exact match.
