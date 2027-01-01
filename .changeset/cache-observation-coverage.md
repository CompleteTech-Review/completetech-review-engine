---
'@ctr/provider-runtime': patch
---

Add an internal offline helper to measure per-run cache observation coverage by comparing a bounded completed-invocation inventory against observations validated by `run-cache-observations`, separating missing observations, positive reads, explicit zeros, and unreported read counters without selecting a hit-rate denominator, logging prompts, or enabling provider telemetry.
