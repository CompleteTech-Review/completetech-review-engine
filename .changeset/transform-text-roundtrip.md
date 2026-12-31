---
'@ctr/review': patch
---

Reject isolated UTF-16 surrogates in `transformWorkflowContext` source text and redactor output using existing sanitized error codes so accepted text round-trips exactly through UTF-8 lineage bytes.
