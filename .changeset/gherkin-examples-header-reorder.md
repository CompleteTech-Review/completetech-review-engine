---
'@ctr/evidence': minor
---

Add an internal offline SpecTrace helper (`analyzeGherkinExamplesHeaderReorders`) that builds on `analyzeGherkinExampleBindings` to detect Scenario Outline edits rotating three or more Examples headers in one cycle while leaving body cells in their previous positions. Preserves row multiplicity, ignores harmless simultaneous column moves and unchanged effective substitutions, excludes unresolved or ambiguous trace targets, omits cell contents, and keeps all outputs capped at `model_inferred`.
