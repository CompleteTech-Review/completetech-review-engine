---
'@ctr/core': minor
'@ctr/review': patch
---

Add explicit evidence-source assignment rules and a validated evidence record schema.
Unknown sources are rejected at runtime, the mock gateway derives levels through the
rule table instead of hardcoding them, and the default blocking floor remains
`static_tool`.
