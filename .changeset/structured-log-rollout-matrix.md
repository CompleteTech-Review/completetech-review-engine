---
'@ctr/evidence': patch
---

Add an internal offline SignalWatch rollout matrix helper that validates all four before/after contract and emission combinations with `validateStructuredLogContract`, separating cross-version-only failures from same-version defects under `static_tool` limits.
