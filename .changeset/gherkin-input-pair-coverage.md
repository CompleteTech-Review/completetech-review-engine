---
'@ctr/evidence': minor
---

Add a package-private offline SpecTrace helper (`analyzeGherkinInputPairCoverage`) that reuses `analyzeGherkinExampleBindings` on paired caller-parsed Scenario Outline inventories to detect lost distinct ordered two-column input combinations by authorized requirement and original row/column locations without exposing cell contents. Separates malformed rows, binding-blocked blocks, missing columns, and incomplete trace data from proven losses, bounds pair expansion, keeps evidence capped at `model_inferred`, and adds tests, an architecture note, and a labeled evaluation fixture corpus.
