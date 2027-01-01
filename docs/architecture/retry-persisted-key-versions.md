# Retry planner compatibility for persisted key versions

`packages/core/src/idempotency.ts` separates current key derivation from stored
reference validation:

- `deriveIdempotencyKey` emits only `ctr:1:<sha256>`, which `IdempotencyKeySchema`
  validates against `IDEMPOTENCY_KEY_VERSION` (`1`).
- `PersistedIdempotencyKeySchema` and `parseIdempotencyKey` accept any recorded key
  with a positive version prefix of up to nine digits
  (`^ctr:[1-9][0-9]{0,8}:[0-9a-f]{64}$`).

The offline retry planner (`planReviewRetry` in
`packages/review/src/review-retry-plan.ts`) and its delay adapter
(`bindRetryAfterDelay` and `planReviewRetryWithDelay` in
`packages/review/src/review-retry-delay-binding.ts`) validate stored write keys
with `PersistedIdempotencyKeySchema` and compare the full recorded string
(`ctr:<version>:<digest>`). They do not re-derive keys, strip version prefixes, or
match by digest alone.

## No alternate key generator

Compatibility for stored references does not introduce a second key generator or
change `IDEMPOTENCY_KEY_VERSION`. Existing core derivation and schemas remain
unchanged. When tests exercise non-current version prefixes, they derive a current
`ctr:1` key with `deriveIdempotencyKey` and construct synthetic stored references
sharing the same digest solely as fixtures.

## Exercised behavior

`packages/review/test/retry-persisted-key-versions.test.ts` checks:

- **Stored-version lifecycle:** `planReviewRetry` and `planReviewRetryWithDelay`
  both run `v1` (derived via `deriveIdempotencyKey`), synthetic `v2`, and synthetic
  `v999999999` (all sharing the same digest) through `pending`, independently
  confirmed `absent`, `deadline - 1` deferral, exact deadline dispatch, `accepted`
  after timeout, and `completed` replay. The full recorded key survives dispatch and
  receipt return unchanged.
- **Cross-version refusal:** pairing a `delayBinding`, `existingHold`, completed
  `receipt`, or `observation` from another version with the same digest is refused
  across `v1`/`v2` and `v2`/`v999999999`.
- **Intentional update:** updating with a distinct recorded versioned key targeting
  a fixed `targetReviewId` dispatches `action: 'update'`, retains the full update
  key through acceptance and replay, refuses reusing `previousWriteKey`, and
  refuses an accepted observation with a different review ID.
- **Out-of-range version rejection:** `ctr:0`, leading-zero `ctr:01`, and
  ten-digit `ctr:1000000000` keys are rejected before planning.

## Offline limits

These tests use a fake clock and synthetic observations only. They do not perform
transport calls, persistence, live `Retry-After` parsing, concurrent locking, or
production retries. Live publisher integration and any coordinated migration to a
new derivation version remain open outside this test.
