---
'@ctr/evidence': patch
---

Add an internal offline projection (`buildTestpilotMinimumLossPairs`) built on `buildTestpilotUniqueLineCoverage` that groups shared changed-line ranges with exactly two distinct contributors by canonical test pair, keeps single-test exposure separate from pair-only loss, excludes three-or-more-contributor lines, withholds exclusivity for incomplete inventories, bounds work by observed contributors without enumerating absent pairs, and preserves `model_inferred` with no claim of test execution or suite selection.
