---
'@ctr/core': patch
---

Capture `input.handler` and `input.fixture` once at the start of `runCustomWorkflowSmoke` so an in-flight smoke run keeps its selected dispatch callback and fixture reference across awaits while preserving callback receiver semantics (`this === input`) and uncloned mutable fixtures.
