# Quote and entitlement admission parity

This note documents the shared changed-line arithmetic boundary verified by
[`apps/worker/test/quote-admission-parity.test.ts`](../../apps/worker/test/quote-admission-parity.test.ts).
It supports the offline parity slice of task #465 (`CTR-E14-F02-T02`, tracing to
`CTR-REQ-032`) without exposing a public quote endpoint, defining monetary rates,
or performing a reservation.

## Boundary under test

The worker parity test connects two real offline functions with no mocks:

1. `calculateSnapshotReviewUnitsV1` from `@ctr/core` totals `additions` and
   `deletions` across captured diff files, rejects invalid counts or unsafe
   aggregate arithmetic with `RangeError`, and returns a frozen
   `ReviewUnitCalculationV1` record (`formulaVersion: 1`).
2. `decideEntitlementAdmission` from `apps/worker/src/entitlement-admission.ts`
   validates the same v1 formula contract (`(additions + deletions) *
presetDepthFactor === reviewUnits`) and checks remaining capacity against
   effective-dated half-open entitlement intervals via `selectEntitlementAt`.

Because the test feeds the output of `calculateSnapshotReviewUnitsV1` directly
into `decideEntitlementAdmission`, any divergence in changed-line counting,
factor handling, or integer validation fails immediately.

## Verified cases

- **Diff shapes:** deletion-only, addition-only, mixed, empty, and reordered
  captured-file lists produce matching counts and identical admission decisions.
- **Capacity boundary:** exact remaining capacity (`usedUnits + reviewUnits ===
limit`) is allowed; one unit short (`usedUnits + reviewUnits === limit + 1`)
  returns `insufficient_capacity`.
- **Effective dates and isolation:** half-open intervals `[effectiveFrom,
effectiveTo)` switch cleanly at a scheduled downgrade instant, reject times
  outside coverage with `entitlement_missing`, and ignore intervals for other
  tenants or keys.
- **Changed depth factor:** increasing `presetDepthFactor` on the same files
  changes the quote and admission outcome; pairing a new factor with a stale
  total returns `invalid_data`.
- **Stale totals after file counts change:** a frozen quote stays detached if
  the caller mutates its file array, recomputing on updated counts changes the
  admission outcome without mutating refused inputs, and mixing stale counts
  with updated totals (or vice versa) returns `invalid_data`.
- **Pre-admission arithmetic failures:** negative counts, negative zero,
  fractional counts, `NaN`, `Infinity`, invalid depth factors, unsafe per-field
  sums across files, unsafe combined sums, and unsafe multiplied totals all
  throw `RangeError` before `decideEntitlementAdmission` is called.

## Fixture values vs. authorized upstream sources

| Input / value                                         | Source in this test              | Required source in production                                                                                  |
| ----------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Captured diff files (`additions`, `deletions`)        | Deterministic inline fixture     | Authorized, immutable pre-run snapshot capture bound to the target repository and head SHA                     |
| `presetDepthFactor`                                   | Explicit test constant           | Owner-approved preset-to-factor mapping recorded with the quote and run                                        |
| `formulaVersion` and `reviewUnits`                    | `calculateSnapshotReviewUnitsV1` | Same v1 calculation (or a newly versioned formula for future changes), retained append-only for completed runs |
| `tenantId` and `key`                                  | Deterministic inline fixture     | Authenticated caller identity and server-derived entitlement key                                               |
| `at` (evaluation instant)                             | Explicit epoch-ms value          | Trusted server clock bound to the quote/admission decision                                                     |
| `intervals` (`effectiveFrom`, `effectiveTo`, `value`) | Synthetic interval fixtures      | Authoritative billing/entitlement store read under tenant isolation                                            |
| `usedUnits`                                           | Synthetic integer usage          | Authoritative ledger aggregate reconciled with atomic reservations                                             |

## Exclusions and open work

This parity test only covers offline changed-line arithmetic. It excludes:

- `POST /review-runs/quote` and any public or authenticated HTTP endpoint
- Monetary cost estimates, currency formatting, or new pricing rates
- Durable reservations, debits, idempotency locks, or concurrency control
- Owner approval of preset depth factors and commercial pricing

See [review-unit-formula.md](review-unit-formula.md) and
[entitlement-admission.md](entitlement-admission.md) for the broader formula
and admission status.
