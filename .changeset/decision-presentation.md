---
'@ctr/core': minor
'@ctr/review': minor
---

Make policy-layer values strict so a misspelled key is rejected instead of silently
falling back to a stricter default; document that a blocking finding takes precedence
over a missing required tool; and surface `incomplete`/`failed` consistently in the
review body, check summary and CLI (including a machine-readable decision outcome).
