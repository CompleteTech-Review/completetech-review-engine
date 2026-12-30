# Pre-stage context evidence source

The internal `loadContextEvidenceSection` adapter accepts the independently
established run binding and an optional trusted local evidence source. The
source receives a frozen `{ tenantId, runId, snapshotId, headSha }` binding and
the caller's abort signal. If no source is composed, the adapter returns the
v1 `unknown` section with no items or provenance. An empty item list is
`complete` only when the source explicitly supplies the complete status, source
identity and digest.

The adapter checks the returned section against all four binding values. A
complete section requires a non-empty source ID of at most 256 UTF-8 bytes, a
lowercase SHA-256 digest, and at most 1000 items. Every item must have exactly
`id`, `summary` and `provenance`, with unique non-empty IDs (at most 256 bytes),
summaries (at most 16,384 bytes) and provenance (at most 1,024 bytes). It makes
detached item copies and checks cancellation after source loading and before
returning.

Call the adapter from the `resolveSharedPrContextArtifact` source callback.
This puts evidence through the ordinary v1 encoder, aggregate byte budget,
artifact digest and immutable tenant/run replay. A later change in local source
data does not replace evidence already committed for that run. The adapter
does not select or authorize a production source, establish source completeness,
change `consumeSharedPrContext`, or wire evidence into a worker.
