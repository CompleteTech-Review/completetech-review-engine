# Adapter cache observation handoff

The Anthropic provider runtime has an internal, opt-in per-call handoff for an
offline caller that already holds trusted `runId` and `invocationId` values.
Create a `RunCacheObservationHandoff` with
`createRunCacheObservationHandoff` and pass it as `runCacheObservation` in that
call's Anthropic-specific options. Its immutable observation snapshots can be
given to `reduceRunCacheObservations`.

The adapter records only the decoded final `usage` and optional `cacheUsage`.
Invoke records after protocol validation and structured output parsing succeed.
Stream records after the stream reaches a valid completed state; cumulative
usage updates from the protocol decoder are represented by that final state.
Errors, invalid completions, parse failures, and cancelled or truncated streams
produce no observation. Each handoff belongs to one call, so overlapping calls
remain isolated. Absent cache fields remain absent and reported zero remains
zero.

This does not change the public provider response or stream events, adapter
defaults, cache controls, route activation, or persistence. The handoff does
not store prompts or text and does not select a cache hit rate denominator.
The caller is responsible for supplying trusted identities and deciding what
to do with the offline summary. It does not establish shared-prefix admission
or live cache behavior.
