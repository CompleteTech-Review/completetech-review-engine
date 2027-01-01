---
'@ctr/evidence': minor
---

Add an internal offline SpecTrace helper to detect when an authorized requirement's retained Gherkin Scenario Outline examples still exercise distinct inputs but collapse to the same expected outcome after a `Then` placeholder is replaced by a constant. Reuses `gherkin-example-bindings` for usable rows and `gherkin-step-outcomes` for resolved phases, preserves `And` and `But` outcome steps, requires explicit row correspondence and previously distinct outcomes, emits trace locations without expanded business values, and caps all evidence at `model_inferred`.
