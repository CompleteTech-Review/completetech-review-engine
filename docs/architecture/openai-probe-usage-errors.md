# OpenAI probe usage error evidence

The OpenAI registry conformance test supplies synthetic responses through an
intercepted `fetch` and the existing `OpenAIProviderAdapter`. It exercises usage
validation at both probe phases. The successful control uses different input and
output counts for structured invocation and streaming, then verifies that the
stored receipt contains the per-counter sums.

For stream completion, synthetic terminal usage with an inconsistent total, a
negative count, or a missing required counter causes a normalized
`invocation_failed` result. The registry stores exactly one failed receipt with
`usage: null`, marks that model revision unhealthy, and denies a subsequent
invocation before another provider request. A failure during the structured
operation similarly stores one failed receipt and proves that the stream request
never starts. These checks also verify that provider details and usage fields do
not appear in the returned failure.

This is offline evidence for adapter and registry behavior using owned synthetic
fixtures. It does not establish live OpenAI usage behavior, commercial credential
provenance, terms eligibility, retention, production transport provenance, or
provider availability. No live request or registry persistence is exercised.
