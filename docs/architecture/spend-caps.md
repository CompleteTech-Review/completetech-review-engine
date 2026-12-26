# Spend caps and headroom snapshots

This bounded implementation follows the
[replacement engineering contract](../spec/replacement-contract-v1.md), derived
from CTR-REQ-016 and issue #469. It does not establish conformance to the unavailable
original specification sections §27/§28. Issue #469 remains open for integrated
runtime enforcement and end-to-end exhaustion propagation.

Migration `0049_spend_caps` gives each ledger account three optional caps, in
integer micros of the account currency. `NULL` means the cap is not set, so
existing accounts keep balance-only admission.

| Column                    | Bound                                                      |
| ------------------------- | ---------------------------------------------------------- |
| `daily_cost_cap_micros`   | Cost committed by reservations admitted in the UTC day     |
| `monthly_cost_cap_micros` | Cost committed by reservations admitted in the UTC month   |
| `run_max_cost_micros`     | Cost committed by every reservation of one `review_run_id` |

## Committed cost and calendar windows

An open reservation counts at its full reserved cost (or its actual usage, if
larger). A settled, released or expired reservation counts at its actual usage, so
released reserve returns to the window and overage never disappears. A reservation
belongs to the window in which it was admitted, including usage recorded after
midnight or month rollover. This measures admission-window commitments, not
cash expenditure by the timestamp of a provider call. A reservation without a
`review_run_id` is its own run.

Migration `0049` adds `usage_reservations.cap_window_at` as the accounting anchor,
separate from `created_at`. Existing `created_at` values remain unchanged, preserving
historical/display metadata and deterministic billing fixture timestamps. Existing
reservations receive one shared migration-transaction timestamp as their initial
`cap_window_at`. This is a conservative one-time accounting anchor, not a
reconstruction of historical admission or provider event time: retained commitments
enter the migration's UTC day and month even when their metadata describes another
period. The migration explicitly backfills the anchor before setting its default,
so the timestamp is retained in rows without embedding an execution-specific
`attmissingval` in the schema catalog. The owner temporarily removes FORCE RLS
inside the migration transaction to include every tenant, then restores it before
completion. It also disables and restores the named reservation transition guard
under the same exclusive table lock, allowing both open and closed rows to receive
the new anchor without changing their status or terms. Catalog equality is checked
across repeated application and reversal.

For new reservations, admission acquires the account row lock and then assigns
`cap_window_at` from the database wall clock, ignoring caller-supplied values.
`created_at` remains caller-preserved metadata. The named admission-time guard
rejects subsequent changes to either timestamp with SQLSTATE `23514` and
`reservation admission time is immutable`. Day and month queries use
`cap_window_at` and UTC half-open intervals: start inclusive, next start exclusive. A
headroom snapshot uses the reservation's admission windows; later reservations
cannot consume an earlier window's headroom. Current-window admission still counts
all commitments in the current window. Lowering a cap does not undo already spent
money or revoke an external call already in flight.

## Admission

The `usage_reservations` admission trigger keeps the balance and safety-reserve
checks and then refuses a reservation that would take the run, the day or the
month past its cap. A refusal raises SQLSTATE `53400` with the message prefix
`spend cap exceeded: <run|daily|monthly> cap`; `spendCapViolation` classifies it.
Idempotent retries return the original reservation before any cap check.

Admissions for one account serialize on the account row lock, which prevents
overspend only under READ COMMITTED: after the lock wait, each later statement in
the trigger takes a fresh snapshot and sees the reservation the previous lock
holder committed. REPEATABLE READ and SERIALIZABLE keep the transaction's first
snapshot, so a concurrently committed reservation would be invisible and both
admissions could fit under the same remaining cap. Admission against an account
with any configured cap therefore fails closed outside READ COMMITTED with
SQLSTATE `55000` and `spend cap admission requires READ COMMITTED isolation`;
`spendCapViolation` does not classify it as a cap. Callers must reserve in a
READ COMMITTED transaction. Uncapped balance-only admission keeps its 0010
behavior.

Cap accounting reads one account's reservations for one window through
`usage_reservations_cap_window_idx (tenant_id, account_id, cap_window_at)`, or one
run's reservations through the partial `usage_reservations_review_run_idx
(tenant_id, review_run_id)`, and sums only those reservations' usage events
through `usage_events_tenant_reservation_idx`. Admission computes the day and month
totals in one range scan and the run total in a second query. The accounting is
inlined in the admission trigger and `spend_headroom`; no separately executable
helper is exposed. Both trigger functions pin `search_path` to `pg_catalog` and
address tables through the trigger's schema.

## Headroom observation is not runtime authorization

`readSpendHeadroom` reads `spend_headroom(tenant, reservation)` through the tenant
query facade. `evaluateSpendGate` compares the snapshot with a proposed maximum
cost and reports each crossed bound: `reservation_closed`,
`reservation_exhausted`, `run_cap`, `daily_cap`, `monthly_cap`. The snapshot reflects
current account caps. JavaScript interfaces reject amounts outside the exact
safe-integer range; database bigint strings must be canonical nonnegative decimal
integers. Values beyond that range fail closed instead of rounding.

Neither function claims spend. Two callers can pass against the same snapshot,
and a cap can change between the read and a paid effect. Recording a usage event
and checking its reservation limit after execution cannot prevent money already
spent. These helpers must not be treated as permission to dispatch a paid call.
Runtime enforcement requires a separately reviewed durable per-effect claim and
dispatch contract, bound to tenant, reservation and an idempotent effect identity,
including concurrency, retries, uncertain completion, settlement and cap changes.

## Exhaustion in decision contracts

`budgetStateFromGate` validates the gate result and produces the agent decision's
`budget` input. An exhausted budget makes `computeAgentDecision` return
`incomplete` (a completed blocking finding still returns `blocking`).
`deriveWorkflowState` returns `incomplete` for exhaustion unless required-work
failure has already produced another non-approved state. Completed findings are
retained, and this state never maps to an `APPROVE` review event. A contradictory
gate result cannot silently erase stop reasons. Callers must retain and propagate
exhaustion for the run; omitting `budget` is not evidence that a gate ran.

## Evidence and remaining acceptance

Core and database-decoder tests exercise pure contracts with synthetic data.
The PostgreSQL suite uses only an owned disposable fixture, never an ambient
`DATABASE_URL`. It checks admission caps, headroom observations, two-connection
concurrent admission at each isolation level, a restricted RLS-subject tenant role
(own-tenant admission and headroom; another tenant's account or reservation
refused with SQLSTATE `23503`; no tenant context refused with `42501`), equality
with the former tenant-wide accounting query on a mixed dataset, historical-window
isolation, forged accounting timestamps, preservation of historical metadata,
legacy migration anchors, timestamp immutability, and migration reversal when the
fixture is enabled. Rollback refuses configured caps with SQLSTATE `23514` and
`cannot discard configured spend caps`. It also refuses any retained reservation
rows with SQLSTATE `23514` and `cannot discard reservation cap windows`, even after
caps are cleared, because dropping their accounting anchors would lose information.
The exact catalog inverse is tested separately with an empty reservation and cap
fixture; no retained usage is deleted to make rollback pass. A skipped fixture
suite is not PostgreSQL evidence.

No worker paid-call dispatch currently consumes these helpers. The default worker
returns `review_execution_not_configured`; the configured execution path uses the
mock pipeline. Missing runtime claim/dispatch integration, durable
budget-state propagation into actual publication, and real owned PostgreSQL
execution remain separate acceptance requirements. Optional-turn stopping (`CTR-E13-F05-T01`) remains outside this slice. No live provider, production deployment or paid-call test is claimed.

## Configuration boundary

`configureSpendCaps` is a server-side database operation. Its caller supplies a
trusted authorizer that authenticates a user and checks current administrator rights
for the requested tenant. An absent or mismatched decision is denied before a
database transaction. Client assertions are not authorization. The account is
selected under tenant RLS and locked before comparing or updating all three caps.
The same transaction inserts an append-only `configuration.spend_caps_updated`
event with the actor, account and old and new values as decimal strings or null.
The operation reads the account's previous cap events under the lock. It sets
both timestamps to the database clock or at least one microsecond after both
the account timestamp and the latest cap event, whichever is later. This keeps
cap events in lock order even if the clock moves backward. The database role
needs read access to those events.
A failed audit insert rolls back the update. Unchanged values produce no event.
The account lock also serializes cap changes with admission. Amounts supplied to
the operation must be nonnegative safe integers or null, in account-currency micros.

The operation is not exposed as an API or dashboard and has no production
authorizer or provisioned database grants. Authorization happens before the
transaction; the integrating service must address concurrent revocation. Direct
database writes by other privileged callers bypass this operation and its audit, so
operators must restrict such privileges. The unit tests use a transaction double;
PostgreSQL rollback, RLS, and concurrent changes require an owned database test.
The owner must define administrator grants and approve deployment; integration
must connect trusted current identity, authorization and the configuration surface.
