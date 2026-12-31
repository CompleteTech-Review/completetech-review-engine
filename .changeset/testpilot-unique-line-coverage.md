---
'@ctr/evidence': patch
---

Add a bounded offline projection (`buildTestpilotUniqueLineCoverage`) on top of `buildTestpilotLineMap` that identifies exclusively covered changed lines, distinguishes shared and no-hit ranges (keeping absent files and uninstrumented lines separate), requires a complete independently supplied test inventory, preserves `model_inferred` with no claim of test execution, and adds a synthetic replay corpus and tests.
