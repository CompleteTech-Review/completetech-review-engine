---
'@ctr/core': minor
'@ctr/review': minor
---

Make policy-layer values strict so a misspelled key is rejected instead of silently
falling back to a stricter default; return per-finding vote summaries as a safe array
keyed by data rather than by caller-controlled object keys; document that a blocking
finding takes precedence over a missing required tool; and surface `incomplete`/`failed`
consistently in the review body, check summary and CLI, including a machine-readable
decision outcome and an explicit `mergeBlocking` flag.
