---
'@ctr/evidence': patch
---

Add `assessArchUnitModuleEvidence` to disambiguate multi-module ArchUnit JUnit reports using caller-supplied `(module, artifactId)` attribution and an independent expected module, validating scope, provenance, and artifact uniqueness before delegating the matching subset to `assessArchUnitEvidence`.
