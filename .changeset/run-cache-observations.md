---
'@ctr/provider-runtime': patch
---

Add an internal offline reducer for single-run cache usage observations that separates reported positive, zero, and unreported cache reads without altering hit rate denominators, telemetry, prompts, public usage, or billing.
