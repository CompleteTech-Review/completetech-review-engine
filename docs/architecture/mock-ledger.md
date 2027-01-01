# Synthetic developer mock usage ledger

Migration 0062 connects the fixed developer fixture's admitted mock reviews to
`usage_events` (CTR-E14-F01-T01). Admission already checks the operator-bound
fixture grant, active billing account and subscription, disabled authoritative
billing channel, and the fixture limit before creating a one-unit, zero-cost
reservation tied to the tenant and run. The worker verifies that reservation
before execution. Neither this path nor the fixture grants authorize real payment,
external providers, production identity or review-unit pricing.

When a new mock execution receipt commits, a restricted database trigger posts
one `review` event against that exact open reservation in the same transaction.
The event records one **synthetic fixture attempt unit**, zero cost, the terminal
execution status and receipt digest. This unit is a fixture counter, not a price,
invoice, measured token count or a general review-unit formula. All committed
terminal statuses, including failed or timed-out stages, are attempts; no passing
review is inferred from a usage event. Reservations remain open and balances are
not settled or debited. The finite developer grant still exhausts conservatively.

The trigger accepts only the fixed developer tenant, account, mock configuration
(`mock-v1` or `mock-observed-v1`),
run and admission reservation key, and checks the tenant transaction context.
Its security-definer entry point is a receipt trigger with public execution
revoked. The worker gets no general ledger insertion or reservation update
privilege. Existing database guards prohibit usage event updates, deletion and
truncation. The receipt and event share one transaction: posting failure rolls
both back; a committed receipt replays without a second event. On cancellation,
crash or database failure that rolls back the transaction, neither receipt nor
usage event is asserted and retry can execute again. A cancellation outcome that
actually commits is recorded as such. The event key is deterministic per run.

This applies to new receipts for the reserved developer fixture only. Historical
receipts are not backfilled, since an old receipt does not establish this posting
contract. Other mock tenants lack a provisioned reservation contract and continue
without these events. Reconciliation, reservation settlement, refunds, production
quota and cost accounting remain separate work. The migration rollback removes the
trigger and function but retains existing immutable events. Stopping admission first
avoids mixed-version posting.

## Acceptance evidence for #462

| Criterion                             | State on main                                                             | Evidence                                                                                                                                                          |
| ------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Entries are append-only               | Met. Updates, deletes and truncation are rejected by triggers.            | `ledger-schema.pg.test.ts` (PostgreSQL behavior); `ledger-append-only-contract.test.ts` (offline source shapes).                                                  |
| Mock runs post reservations and usage | Met for the reserved developer fixture only. Open for other mock tenants. | `snapshot-admission.integration.test.ts` (fixture admission, reservation and usage); `mock-ledger.test.mjs` (worker posting and replay); both require PostgreSQL. |

The offline test inspects active migration source for the expected guard and
posting trigger definitions, function bindings, fixture tenant, run-bound
reservation lookup, and the usage INSERT's column-to-value mapping. It scans
later forward migrations for common changes to these triggers and functions,
including literal SQL passed to EXECUTE or EXECUTE format. Quoted documentation
is ignored. The PostgreSQL suites verify trigger execution and transaction
behavior, including SQL assembled at runtime.

Posting synthetic reservations and usage for other mock tenants remains open in
#462 (CTR-E14-F01-T01). The developer fixture demonstrates the use of a fixed,
zero-cost attempt unit. The published review-unit formula (CTR-E14-F02-T01) and
priced reservations at admission (CTR-E14-F03-T01) both build on the ledger skeleton.

## Inspecting developer usage

For a local developer fixture database, run:

```bash
pnpm --silent --filter @ctr/db inspect:mock-ledger <run-uuid>
```

Set `DATABASE_URL` to the local fixture database first. The command refuses production
mode and nonlocal database targets, uses existing database permissions and tenant RLS,
sets the fixed developer fixture tenant, and reads usage events for the supplied run in
a read-only snapshot. It prints a JSON array ordered by event time and ID; an empty array
can mean no event or no visible event under the database role. Numeric amounts remain
strings to preserve precision. No HTTP endpoint or customer interface is added. Treat the
output and database credentials as operational data. A local tunnel can point at a remote
database, so operators must use only an intended local fixture database. The command does
not create privileges or bypass RLS, and does not inspect other mock tenants, reservations,
settlements or credit entries. A successful read does not prove a run was billed or settled.

The worker's owned PostgreSQL integration test also calls the same inspection function using
a separate connection and the fixture schema. It executes two distinct runs through the
execution store, verifies each lookup contains only that run's committed event and matching
reservation, and checks stable event identity across replay. Unknown runs and rolled-back
attempts return no rows; a retry makes the event visible. The test retains the worker-role
privilege assertions, so inspection does not grant ledger access to the worker.

The worker suite also proves rejection of present but ineligible developer reservations.
Each rejected run has its own reservation changed independently: an incorrect idempotency
key, requested units other than one, nonzero requested cost, or a `released` status. Each
case has a separate run with a valid reservation to verify neighboring rows stay unchanged.
The execution store rejects each request before invoking its callback; the run remains
`admitted` with no execution evidence or usage event. A valid reservation succeeds, and
replay returns the same receipt without invoking the callback a second time. These checks
cover the worker's fixture account, run-bound key, one-unit, zero-cost and reserved-status
predicates against the owned PostgreSQL fixture.

Run the worker PostgreSQL suite with:

```bash
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/worker exec vitest run test/mock-ledger.test.mjs --maxWorkers=1
```
