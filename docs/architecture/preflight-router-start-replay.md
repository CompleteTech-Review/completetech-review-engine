# Preflight-to-router start replay

`packages/model-registry/test/preflight-router-start-replay.test.ts` is a
test-only composition fixture that pairs `admitReservation` with
`executeRouterStage` for the same synthetic tenant and pinned mock model
reference.

## Fixture shape

- Both seams share a single synthetic `tenantId`, pinned `modelId` and
  `modelVersion`, and a mock model alias configured for `invoke` with
  `requireStructuredOutput: true`.
- `startRouterAfterPreflight` is a local test helper. It calls
  `admitReservation` with local evidence and a recording `reserve` callback,
  and invokes `executeRouterStage` only when admission returns `allowed: true`.
- Router dependencies use the existing `RouterStageDependencies` interfaces
  (`runtime.invoke`, `store.read`, `store.record`, and `preflightInputTokens`)
  backed by in-memory doubles and a shared event log.
- `Date.now` is pinned during each test so the 30-second evidence validity
  window is deterministic.

## Covered cases

- **Success ordering:** confirms the exact sequence `readEvidence`, `reserve`,
  `store.read`, `preflightInputTokens`, `runtime.invoke`, and `store.record`,
  with the tenant and pinned model reference carried into both seams.
- **Independent denials:** fails authorization, structured output capability,
  region, spend headroom, and health one at a time, asserting the exact bounded
  reason (`authorization`, `capabilities`, `region`, `spend`, `health`), zero
  reservations, and zero router operations.
- **Ambiguous reservation exception:** rejects from `reserve` with a synthetic
  error message and confirms the result is bounded to `unavailable`, with a
  single reservation attempt (no automatic retry) and zero router operations.
- **Cancellation while awaiting evidence:** aborts while `readEvidence` is
  pending, resolves late evidence afterward, and confirms the result is
  `cancelled` with zero reservations, no retry, and zero router operations.

## Limitations

- The composition is test-only. It adds no package exports, no workflow wiring,
  no provider connections, no authoritative policy or evidence sources, and no
  ledger persistence.
- `admitReservation` evaluates point-in-time evidence and headroom; it does not
  replace atomic reservation enforcement, idempotency handling for ambiguous
  reservation failures, or execution-time registry authorization, health, terms,
  and provider checks.
- Wiring the five pre-reservation checks to authoritative evidence and a
  durable run-start contract remains an open decision and integration task for
  the owning team (see #797 and
  [reservation-preflight.md](reservation-preflight.md)).
