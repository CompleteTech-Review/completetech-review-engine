---
'@ctr/review': patch
---

Add an offline `assessVisualDiffFinalAttempts` boundary that selects each variant's final comparison from a trusted per-variant attempt inventory before delegating to `assessVisualDiffArtifactPairs` and `assessVisualSnapshotMatrix`.
