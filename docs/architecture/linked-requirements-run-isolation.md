# Linked-requirements concurrent run isolation

`linked-requirements-run-isolation.test.ts` exercises `consumeSharedPrContext`
for two distinct synthetic runs (`runA` and `runB`) that share the same tenant,
repository, pull request number, and reviewed head SHA, backed by one in-memory
`SharedPrContextArtifactRepository` fixture store keyed by `(tenantId, runId)`.
Each run receives a valid narrower admitted-capture binding and its own pinned
synthetic requirements source with distinguishable `sourceId`, `sourceDigest`,
and item text.

## Covered cases

- **Interleaved first creation and reverse-order commit:** Both runs pause
  inside deferred requirements loaders after capture authorization. Each loader
  receives a frozen binding matching its own run. Run B commits while run A is
  still in flight, then run A commits. Both runs are replayed against a loader
  that throws if called; each replay returns its original artifact
  byte-for-byte with zero replay loader calls, verified SHA-256 `contextHash`,
  `byteLength`, `captureContentHash`, provenance, normalized items, and no
  sibling text.
- **Cancellation and retry:** Run A's `AbortSignal` aborts during interleaved
  loading while run B remains active. Run A rejects with the cancellation error
  and leaves its key absent; run B commits intact. Retrying run A commits its
  own artifact without altering run B's committed bytes.
- **Unavailable source and retry:** Run A's loader rejects as unavailable during
  interleaved loading and leaves its key absent while run B commits. Retrying
  run A commits independently and run B replays unchanged against a failing
  loader.
- **Sibling run binding rejection:** A requirements section returned to run A
  with run B's binding (both full sibling provenance and `runId`-only mismatch)
  fails with `requirements binding rejected`, leaves run A uncommitted, and
  does not disturb run B or a subsequent valid retry for run A.
- **Unchanged defaults and byte budget:** Omitting `requirementsLoader` for one
  run preserves `auxiliary.requirements.status === 'unknown'` (with no `items`,
  `sourceId`, or `sourceDigest`) even after a sibling run commits `complete`.
  Rejecting an over-budget uncommitted run leaves its key absent without
  truncation or changing the sibling's committed artifact.

The established unknown section behavior, `SharedPrContextArtifactRepository`
contract, and v1 context budget remain untouched. No production code was
modified.

## Run offline

```bash
pnpm --filter @ctr/review exec vitest run test/linked-requirements-run-isolation.test.ts --maxWorkers=1
```

## What remains unverified

This suite uses only synthetic records, fake admitted-capture readers, fake
requirements loaders, and an in-memory fixture repository. It does not exercise
PostgreSQL, S3, Temporal, live GitHub captures, real linked-requirements
sources, expiry or retention enforcement, or multi-process contention. Production
source selection, authorization, and full verification under #343 and #789
remain open.
