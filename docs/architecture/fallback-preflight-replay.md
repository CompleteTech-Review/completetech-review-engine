# Fallback preflight replay

`packages/model-registry/test/fallback-preflight-replay.test.ts` replays a
successful `decideFallbackSubstitution` result through `admitReservation` using
local evidence readers and synthetic fixture callbacks.

The replay starts from a rejected preferred model (`openai`, rejected as
`not_independent` against another reviewer's provider fingerprint) and selects
an approved replacement (`anthropic`) with its own model ID, model version,
connection ID, connection version, alias, region, spend headroom snapshot and
health evidence. Spend evidence is produced through `readSpendHeadroom` against
a read-only synthetic query facade asserting only `SELECT` reads against
`spend_headroom`.

## What the replay verifies

- Selection alone performs no evidence read, headroom query or reservation.
- A successful fallback passes all five preflight checks and calls `reserve`
  once with the fallback route.
- Substituting an original-route observation into any one of `authorization`,
  `capabilities`, `region`, `spend` or `health` fails closed with that exact
  reason and zero reservation calls.
- A changed `connectionVersion` on the same fallback model is denied with
  `authorization` and zero reservation calls.
- Insufficient spend headroom or an unhealthy fallback still denies admission
  after substitution without reserving.
- Cancellation before reservation returns `cancelled` with zero reservation
  calls.
- An ambiguous reservation failure returns `unavailable` with no automatic
  second reservation attempt.

## What stays open

This replay uses synthetic in-memory fixtures and callbacks with no database
writes, provider access or workflow runtime integration. It does not prove live
authorization, atomic durable spend reservation, durable substitution audit
recording or cross-process concurrency enforcement. Wiring the pre-reservation
checks and fallback decision into the workflow runtime with authoritative
evidence sources and persistent audit records remains open for issues #797 and
#798.
