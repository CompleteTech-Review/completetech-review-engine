---
'@ctr/provider-runtime': minor
---

Add a regional Google Vertex AI source adapter for Anthropic text models with a distinct provider identity in responses, errors and probe reports.
Reject region names longer than 52 characters so the regional endpoint fits within the DNS label limit.
