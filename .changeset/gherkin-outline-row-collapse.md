---
'@ctr/evidence': minor
---

Add an internal offline SpecTrace helper to detect when different usable Gherkin Scenario Outline Examples rows expand into the exact same step sequence for the same outline and effective requirement scope. Reuses `gherkin-example-bindings` validation and attribution, requires explicit placeholder spans and text-only steps, bounds expansion work, emits row coordinates only, and keeps all evidence capped at `model_inferred`.
