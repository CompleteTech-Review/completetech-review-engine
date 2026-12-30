---
'@ctr/worker': patch
---

Snapshot and validate `inheritedLayers` (including nested `values`, `mandatoryAgents`, and `allowedProviders` lists) before `resolveBasePolicy` awaits the base blob reader so concurrent or in-flight caller mutations cannot change the effective floor or provenance.
