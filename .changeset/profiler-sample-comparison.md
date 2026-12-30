---
'@ctr/review': patch
---

Add an offline profiler-specific sample comparison adapter for PerfLens that validates paired normalized samples, revision/finding bindings, and caller-supplied attestation before delegating to `assessPerfLensComparison`.
