# Compatible cache read observations

The OpenAI-compatible response decoder retains a validated `prompt_tokens_details.cached_tokens` count for the adapter's internal run observation handoff. The count is optional: an absent field stays unreported, and an explicit zero stays zero. Counts must be non-negative safe integers no greater than `prompt_tokens`. Public provider responses are unchanged, and `usage.inputTokens` remains the provider's full prompt token count; cached tokens are not added a second time.

Capture is opt-in through `runCacheObservation` and happens only after response decoding, structured output validation and the final cancellation check succeed. The handoff contains trusted run and invocation identities, token usage and the optional cache read count. It never receives prompt or response text. The existing run reducer deduplicates identical invocation replays and rejects conflicting duplicates; observations remain scoped to their supplied run and invocation IDs.

The offline byte exchange tests cover absent, zero, partial, full and excessive counts, invalid structured output, cancellation, replay deduplication and invocation isolation. This does not establish live provider conformance, provider settings or cache activation. A hit-rate denominator and telemetry publication remain undecided; this observation path publishes no telemetry.
