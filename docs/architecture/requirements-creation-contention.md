# Requirements loader creation contention

`packages/review/test/requirements-creation-contention.test.ts` exercises the
optional `TrustedSharedContextRequirementsLoader` through
`consumeSharedPrContext` when multiple callers race on the first creation of a
shared PR context artifact for the same `(tenantId, runId)` key.

Existing artifact tests (`shared-pr-context-artifact.test.ts`) serialize
generic source builders, and existing consumer tests
(`shared-pr-context-consumer.test.ts`) cover sequential reuse and single-caller
failures. This test suite closes the gap between them using a deterministic
barrier inside the first requirements loader and distinguishable pinned
requirements sources (`sourceA` and `sourceB`).

## Covered scenarios

- **Competing first reads:** Both callers check capture authority via their
  admitted-capture reader before entering the repository. Only the winning
  creator invokes its requirements loader; its IDs, `sourceId`, `sourceDigest`,
  and hashed UTF-8 bytes become the single committed artifact returned to both
  callers and subsequent replays.
- **Replay after lost acknowledgement:** When the repository commits the
  artifact and rejects the committing caller with a simulated lost
  acknowledgement, retries from either caller recheck capture authority and
  return the exact committed bytes without invoking either loader.
- **Pre-commit loader failure and malformed partial payload:** When the initial
  loader fails before commit or returns a rejected `partial` section, the
  repository leaves the key absent. The waiting caller then becomes the sole
  creator and commits a clean artifact containing only its own pinned
  requirements with no inherited partial items.
- **Independently cancelled waiter:** Aborting a waiter's `AbortSignal` while
  the creator is paused rejects only that waiter without invoking its loader or
  aborting the active creator. Once released, the creator commits valid bytes
  that remain reusable by subsequent authorized callers.
- **Unauthorized competing caller:** A caller whose admitted-capture read is
  denied fails before touching the repository or invoking its loader and does
  not affect the in-flight winner.

## Fixture boundary

- The controlled in-memory repository implements the documented
  `SharedPrContextArtifactRepository.getOrCreate` contract: at most one creator
  in flight per `(tenantId, runId)` key, immutable committed bytes on replay,
  absent key after rejection, and independent waiter cancellation via
  `AbortSignal`.
- It is a synthetic single-process test double. It does not exercise Postgres
  advisory locks or transactions, S3/evidence envelope encryption, expiry
  deadlines, network partitions, or multi-process contention.
- Admitted captures and requirements loaders are pinned fixtures. No production
  requirements source is selected, and storage semantics, v1 format, budgets,
  and production sources remain unchanged.
- Live database, security, privacy, and #343 / #789 acceptance gates remain
  open outside this offline test slice.
