---
'@ctr/core': minor
'@ctr/review': minor
---

Add the provider adapter interface for model inference: one typed port covering
invocation, streaming, structured output validated with a bounded declarative zod subset, and usage reporting, plus
a shared error taxonomy that normalizes provider failures (`ProviderError`) and
classifies retryability. `@ctr/review` adds a deterministic in-memory `MockProviderAdapter`
that makes no network calls.
