# Linked-requirements waiter cancellation

The test suite in
[linked-requirements-waiter-cancellation.test.ts](../../packages/review/test/linked-requirements-waiter-cancellation.test.ts)
verifies independent cancellation of a waiting consumer and an active creator
in `consumeSharedPrContext` when an optional
`TrustedSharedContextRequirementsLoader` is supplied. No database changes,
live requirements sources, or v1 context format changes are included.

## Covered behaviors

- **Cancelled waiter does not affect creator:** The first authorized caller
  enters `requirementsLoader.load` and pauses on a deterministic barrier. A
  second authorized caller for the same `(tenantId, runId)` queues behind it in
  the serializing fake repository. Aborting only the waiter rejects the waiter
  immediately with its abort reason before the creator barrier is released,
  leaves the waiter's loader uncalled, and lets the creator finish and commit
  exactly once. Subsequent replay requires fresh capture authorization (a
  revoked read rejects without touching loaders or the committed artifact) and
  returns the exact committed `encodedContext`, `byteLength`, and `contextHash`
  without reloading.
- **Cancelled creator leaves no artifact (late loader return):** With the roles
  reversed, the creator is held inside `requirementsLoader.load` while a live
  authorized caller queues behind it. Aborting only the creator and releasing
  its loader so it still resolves causes `consumeSharedPrContext` to reject
  with the creator's abort reason and commit nothing. Once the creator releases
  the per-key slot, the queued live caller builds and commits one immutable
  artifact from its own pinned requirements source. Committed provenance
  (`sourceId`, `sourceDigest`, sorted `items`, `formatVersion: 1`, binding
  fields, and `captureContentHash`), `byteLength`, and `contextHash` match the
  live caller's source, and replay after fresh authorization is byte-identical.
- **Cancelled creator leaves no artifact (abort-aware loader):** When the
  creator's loader rejects on the forwarded `AbortSignal`, the creator fails
  without committing and the queued live caller proceeds to build and commit
  from its own bound source.
- **Unauthorized second caller:** When capture authorization fails for a second
  caller while the creator is held in the loader, that caller rejects before
  entering the repository queue or invoking its loader, and the active creator
  still commits normally.

## Repository assumptions

The in-memory fake repository in the suite implements the
`SharedPrContextArtifactRepository` contract under these assumptions:

- Calls to `getOrCreate` are serialized per `(tenantId, runId)` key so at most
  one `create` callback runs at a time for a given key.
- A waiter queued behind an active creator observes its own `AbortSignal`
  independently of the creator's signal, removes its abort listener on
  settlement, and rejects with its abort reason without cancelling or blocking
  the active creator.
- At most one immutable, frozen artifact is committed per key and returned on
  subsequent authorized calls.
- A creator that rejects or aborts before commit leaves the key absent and
  releases the per-key slot so a queued live caller can attempt creation.

## Limits and open work

- **Offline fake harness only:** This suite uses an in-memory serializing
  repository, fake admitted reader, and pinned synthetic requirements loaders.
  PostgreSQL transaction serialization, advisory locking, expiry enforcement,
  Temporal worker timeout coordination, and live S3/database integration run
  only on GitHub CI or in live environments.
- **No format or source change:** The v1 context format, retention rules, and
  existing `unknown` default when no loader is provided remain unchanged.
  Production planner requirements source selection and full issue `#343`
  acceptance remain open.
