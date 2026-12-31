---
'@ctr/evidence': patch
---

Add an internal bounded offline helper to detect retained Prometheus alert labels that switch between simple `$labels.name` source copies, with deterministic diagnostics that omit template bodies and literal values and assign `static_tool` only when trusted provenance validates.
