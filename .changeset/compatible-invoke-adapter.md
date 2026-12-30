---
'@ctr/provider-runtime': patch
---

Add an internal offline `CompatibleInvokeAdapter` wrapping the OpenAI-compatible codec over an injected synthetic byte exchange with byte-limit enforcement before fatal UTF-8 decoding, normalized errors, explicit stream rejection and completion tracking.
