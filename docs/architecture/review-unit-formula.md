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

| Criterion                                      | Evidence already on main                                                                                                                                                                     | Remaining boundary                                                                                                                                                                                                                                                              |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deterministic and published                    | The v1 function and examples above specify the arithmetic; its unit tests cover repeatability, invalid inputs and safe-integer boundaries.                                                   | The owner must approve the preset-to-factor mapping; customer-facing publication is tracked by #878.                                                                                                                                                                            |
| Never changed retroactively for completed runs | The calculation returns an immutable, detached v1 snapshot. Migration 0052 makes stored quote units and formula versions append-only; `ledger-schema.pg.test.ts` checks the database guards. | A frozen in-memory object and an optional run reference do not establish durable historical pricing. The quote and admission integration owners must retain the original inputs, version and result for each run and read those records rather than recalculate completed runs. |

Future formula changes must use a new version and leave v1 semantics and historical
records intact. The quote table does not currently store the diff counts or depth
factor, and no production path here binds a calculation to every completed run.
This criterion therefore remains open until the integration is implemented and
verified, including a completed-run test across a formula or mapping change.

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
