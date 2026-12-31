---
'@ctr/evidence': minor
---

Add an internal offline SpecTrace helper to detect contradictory expected-output tuples among usable rows in a single Gherkin Scenario Outline, reusing `analyzeGherkinExampleBindings` for row eligibility and authorized target resolution, preserving `unknown` coverage for incomplete inventories or unsupported bindings, retaining file and row locations without exposing cell text, and keeping all evidence capped at `model_inferred`.
