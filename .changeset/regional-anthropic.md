---
'@ctr/provider-runtime': minor
---

Add a regional Google Vertex AI source adapter for Anthropic text models with a distinct provider identity in responses, errors and probe reports.
Reject region names longer than 52 characters so the regional endpoint fits within the DNS label limit.
Keep credentials, admission checks and endpoint selection private at runtime for both Anthropic adapters.
Freeze validated requests before encoding and rebuild sanitized errors for both Anthropic routes.
Prevent runtime reassignment of either adapter’s provider identity.
Protect the configured timeout and system prompt caching preference from runtime reassignment on both routes.
