---
'@ctr/evidence': minor
---

Add an internal offline SpecTrace helper (`analyzeGherkinExampleDomainContractions`) that builds on `analyzeGherkinExampleBindings` with explicit outline and block correspondences to report when a matched Scenario Outline `Examples` block keeps the same row count while losing distinct exact values for a referenced placeholder. Outputs include lost values, contributing `beforeRowLines`, and uniquely authorized trace references, remain capped at `model_inferred`, and do not change public exports or register new tools.
