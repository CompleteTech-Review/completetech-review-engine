# Review unit formula

This internal formula supports task #464 under feature #209 and traces
`CTR-E14-F02-T01` to `CTR-REQ-032`. Issue #236 tracks the original
specification source. [Replacement engineering contract](../spec/replacement-contract-v1.md)

`calculateReviewUnitsV1` reads `additions`, `deletions`, and `presetDepthFactor`.
It uses the existing snapshot convention of counting additions and deletions
together, then multiplies their sum by the caller-supplied factor. Each diff
count must be a nonnegative safe integer and cannot be negative zero. The factor
must be an explicit positive safe integer. The function rejects results outside
the safe integer range. [Formula implementation](../../packages/core/src/review-unit-formula.ts),
[GitHub snapshot](../../packages/github-app/src/snapshot.ts)

For a synthetic example, 7 additions and 3 deletions with a factor of 2 yield
20 review units. The function returns a frozen record detached from the caller’s
input. The record carries the three input values, `reviewUnits`, and
`formulaVersion` set to `1`. [Synthetic tests](../../packages/core/test/review-unit-formula.test.ts)

The arithmetic performs no I/O and can proceed in parallel with the ledger work.
Issue #464 depends on the #462 ledger, which depends on #308. The published
formula needs an approved preset-to-factor mapping. Ledger integration needs to
retain the formula version, inputs, and result together so completed runs retain
their recorded units when the mapping or formula changes. The quote endpoint and
its display are tracked by #465 and #878.

## Acceptance evidence and remaining work

| Criterion                                      | Evidence already on main                                                                                                                                                                                                                                                                                                                                  | Remaining boundary                                                                                                                                                                                                                                       |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deterministic and published                    | The v1 function and examples above specify the arithmetic; its unit tests cover repeatability, invalid inputs and safe-integer boundaries.                                                                                                                                                                                                                | The owner must approve the preset-to-factor mapping; customer-facing publication is tracked by #878.                                                                                                                                                     |
| Never changed retroactively for completed runs | The calculation returns an immutable, detached v1 snapshot. Migration 0052 makes stored quote units and formula versions append-only; migration 0074 adds nullable `additions`, `deletions`, and `preset_depth_factor` columns with all-or-none, safe-integer range, and exact `v1` arithmetic checks, plus rollback refusal when any row retains inputs. | Legacy rows remain with unknown (`NULL`) inputs and are never backfilled with invented factors. No production write or admission path currently binds every completed run to a stored quote calculation, and `POST /review-runs/quote` is not yet wired. |

Future formula changes must use a new version and leave v1 semantics and historical
records intact. Migration 0074 stores the three inputs alongside `quoted_units` and
`formula_version` using exact `numeric` arithmetic for `'v1'` rows, leaving existing
append-only triggers and tenant RLS policies unchanged. Because no production path
yet writes a quote record for every completed run, this criterion remains open until
quote and admission integration is implemented and verified against a live database.

## Migration 0074 rollout limits

- **Legacy rows:** Rows created before migration 0074 keep `NULL` for `additions`,
  `deletions`, and `preset_depth_factor`. Do not invent historical depth factors.
- **Exact `v1` agreement:** The check constraint compares
  `(additions::numeric + deletions::numeric) * preset_depth_factor::numeric = quoted_units`
  only when inputs are present and `formula_version = 'v1'`. Future formula versions
  (such as `'v2'`) are not constrained by the v1 formula while still requiring
  complete, in-range inputs if any input is supplied.
- **Rollback:** `0074_quote_inputs.down.sql` acquires an `ACCESS EXCLUSIVE` lock,
  checks all tenants with row security temporarily disabled, and refuses to run if
  any row has retained inputs. Rollback succeeds only when every row has all three
  new columns set to `NULL`.
- **Verification and catalog baseline:** The disposable PostgreSQL test in
  `packages/db/test/quote-inputs.pg.test.ts` and the PostgreSQL 16 catalog baseline
  (`packages/db/test/fixtures/migration-catalog-pg16.json`) are checked in CI.
  Regenerate the baseline deliberately with PostgreSQL 16 after reviewing the
  migration, inverse, catalog diff, and independent schema-only dump; CI verifies
  the committed baseline and never regenerates it automatically.
- **Out of scope:** This migration does not define preset selection, commercial
  pricing, or customer billing. The owner must approve preset-to-factor mappings and
  pricing before customer-facing quotes ship.

## Quote endpoint integration status

The offline `calculateSnapshotReviewUnitsV1` helper totals the additions and
deletions on captured snapshot files and applies the v1 formula. It validates
each count and rejects unsafe totals. Its inputs are not authenticated and it
does not calculate a monetary cost, reserve funds, or start a run. The tests use
synthetic file counts and factors.

`POST /review-runs/quote` is not yet available. The owner must approve preset
depth factors and the commercial pricing basis. The quote and admission
integration owners must provide authorized access to a trusted pre-run snapshot,
use the same immutable snapshot and formula inputs at admission, calculate the
expected cost from an approved price, and handle changed heads and failed
acquisition without quoting stale or untrusted data. The existing admission path
persists captured files but does not yet consume this calculation. A live
customer quote and its agreement with admission remain unverified.
