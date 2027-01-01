# Context loader configuration replay

The replay suite in
[context-loader-configuration-replay.test.ts](../../packages/review/test/context-loader-configuration-replay.test.ts)
verifies how `consumeSharedPrContext` and `resolveSharedPrContextArtifact`
behave when the optional `TrustedSharedContextRequirementsLoader` composition
changes between first creation and later replays of a shared PR context
artifact. Production source, the v1 encoded format, and storage services are
unchanged.

## First-creator semantics

A shared PR context artifact is keyed by `(tenantId, runId)` in the artifact
repository and is immutable once committed. The requirements loader
configuration of the **first successful creator** determines the committed
`auxiliary.requirements` section for that run:

- **Created without a loader, replayed with a loader:** When the first call
  omits `requirementsLoader`, the committed artifact records
  `auxiliary.requirements.status` as `unknown` with no `sourceId`,
  `sourceDigest`, or `items`. Later calls that supply a loader capable of
  returning complete linked requirements still receive the exact committed
  bytes, `byteLength`, and SHA-256 `contextHash` with `status: 'unknown'`. The
  later loader is invoked `0` times and cannot retrofit or overwrite the
  artifact.
- **Created with a loader, replayed without a loader (or with a different
  loader):** When the first call supplies a loader that returns a valid
  `complete` section, those validated requirements (`sourceId`, `sourceDigest`,
  and copied `items`) are committed into the hashed v1 bytes. Later calls that
  omit `requirementsLoader` (or pass a different loader) receive the exact
  committed bytes, `byteLength`, and `contextHash` with the original populated
  requirements section intact. The original loader is invoked `1` time total,
  and any alternate loader is invoked `0` times.

## Authority checks and denied replays

Every call to `consumeSharedPrContext` performs a fresh admitted-capture read
before consulting the artifact repository:

- A revoked or failing `reader.read` rejects immediately without calling
  `repository.getOrCreate`, without invoking any requirements loader, and
  without mutating or clearing the committed artifact.
- After access is restored, the next call rechecks capture authority and
  returns the first creator's committed artifact byte-for-byte with unchanged
  digest and requirements status.

## Limits

- **Offline in-memory scope:** This replay exercises `consumeSharedPrContext`
  and `resolveSharedPrContextArtifact` against a shared in-memory repository
  and fake admitted-capture readers/loaders. Postgres, Temporal, and S3
  integration remain covered only in GitHub CI.
- **No retrofit or migration:** Existing immutable artifacts created under an
  earlier composition remain unchanged. Changing loader composition only
  affects runs whose artifact key has not yet been committed.
- **Unchanged acceptance status:** This does not change production routing,
  planner source selection, symbol observation, or evidence assembly. Full
  issue `#343` remains open.
