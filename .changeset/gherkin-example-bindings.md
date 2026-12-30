---
'@ctr/evidence': minor
---

Add an internal offline SpecTrace helper to validate caller-parsed Gherkin Scenario Outline example bindings (duplicate columns, ragged rows, missing placeholder bindings, and empty/missing blocks), associate deterministic gaps with affected requirements and blocks while preserving valid sibling rows, and keep all trace coverage capped at `model_inferred`.
