# Marketplace synthetic action sequence

`apps/worker/test/marketplace-action-sequence.test.ts` replays all five normalized
Marketplace actions in order through `projectMarketplaceEntitlementChange` using
synthetic observations stored in `apps/worker/test/fixtures/marketplace-actions.json`.

The fixture is explicitly synthetic and offline. It does not model guessed GitHub
Marketplace wire payloads, real endpoints, webhook signatures, or real catalog plan
values.

## Covered sequence

Using a test-only in-memory subscription snapshot and delivery ledger, the test
replays:

1. `purchased` (`set` active plan)
2. `pending_change` (`schedule` future downgrade while retaining the current plan)
3. `pending_change_cancelled` (`cancel_schedule` matching the active pending change ID)
4. `changed` (`set` effective plan change)
5. `cancelled` (`end` subscription)

After each step, the test checks both the current and scheduled state against an
independent stubbed paginated `Reader` (including a matched decoy record so multiple
pages are read) via `marketplaceDriftReport`.

## Negative and fault cases

- Duplicate delivery replay immediately after each step and replay of an earlier
  applied delivery later in the sequence return `{ kind: 'replay' }` with no state
  change or duplicate operation recorded.
- A `pending_change_cancelled` observation with a mismatched `changeId` throws
  `Pending change mismatch` without modifying the snapshot, delivery ledger, or
  operation log.
- Deliberately divergent remote schedules (a missing schedule while a downgrade is
  scheduled locally, and a stale remote schedule after local cancellation) produce
  a `mismatched` drift proposal with `differences: ['scheduled']` rather than false
  agreement.
- A failing subsequent page from either the stubbed Marketplace reader or the local
  reader produces `{ kind: 'unavailable', source }` with no proposals and no false
  agreement.

## Limits

This test runs in the ordinary worker Vitest suite and exercises only the existing
pure projection and offline drift report. It introduces no new entitlement policy,
durable atomic storage, webhook verification, scheduler, or live GitHub Marketplace
integration. Real recorded Marketplace payloads, compliance handling, durable
idempotency persistence, and live stubbed-endpoint verification remain open for the
owner.
