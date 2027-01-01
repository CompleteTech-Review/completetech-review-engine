---
'@ctr/evidence': patch
---

Snapshot trusted binding, envelope and change fields once in `normalizeDependencyReviewDelta` so extra metadata is excluded and getters changing on repeated reads cannot bypass validation.
