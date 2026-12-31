---
'@ctr/evidence': patch
---

Add an internal offline SpecTrace helper to validate caller-parsed Gherkin Scenario Outline title placeholder bindings by reusing existing example row and header validation, isolating title-blocked rows with affected authorized requirement references, and keeping all output capped at `model_inferred`.
