---
'@ctr/evidence': minor
---

Add an internal offline SpecTrace helper to detect when Gherkin Scenario Outline edits cause distinct Examples rows with different inputs and distinct expected values to newly coincide on the same complete rendered `Then` assertion sequence. Uses explicit feature, scenario, Examples block, and row identities, groups in O(n) by complete assertion sequences, excludes and reports unresolved placeholders, enforces input and output bounds, emits no cell or step values, and caps evidence at `model_inferred`.
