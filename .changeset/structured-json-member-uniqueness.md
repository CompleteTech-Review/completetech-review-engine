---
'@ctr/core': patch
---

Reject structured JSON outputs containing duplicate decoded object member names or excessive nesting depth as `output_invalid` in `parseStructuredOutput` before schema validation.
