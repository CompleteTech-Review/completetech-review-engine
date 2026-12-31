# Browser Expansion Corpus v1

Offline synthetic evaluation corpus for PlatformScout's `findBrowserTargetExpansion`
helper in `@ctr/evidence`.

All cases hold the same four normalized feature usages fixed and compare
`beforeTargets` against `afterTargets` using a small synthetic compatibility
table (`revision: "synthetic-compat-2026-01"`). Expected labels are authored
independently of the implementation and record exact feature, source coordinate
(`repository`, `revision`, `path`, `line`), browser/version tuple, status,
reason, flags, `newTargets`, and `tableRevision`.

Fallback selection, Browserslist query resolution, and network data are out of
scope and excluded.

## Labels

- `newlyUnsupported`: Determinate incompatibilities on newly added targets
  (`status: "unsupported"`, `reason: "table-unsupported"`). Existing unsupported
  tuples present in `beforeTargets` (such as `css.subgrid` on `alpha 10`) are
  not charged to the expansion.
- `partial`: Determinate partial-support results on newly added targets
  (`status: "partial"`, with `reason: "table-partial"` or
  `reason: "support-flags"` when a `supported` entry carries flags).
- `unknown`: Indeterminate results from absent table rows (`missing-entry`) or
  an omitted table (`missing-table`). Reported separately and excluded from
  determinate precision and recall.
- Supported cells (`status: "supported"` with no flags) are determinate
  negatives and are omitted from all three diagnostic buckets.

## Cases

| Case ID                                            | What it covers                                                                                                    |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `expansion-mixed-support-and-existing-unsupported` | Newly added `alpha 9` with supported, unsupported, partial, and absent cells while keeping unsupported `alpha 10` |
| `expansion-duplicates-reordering-and-removal`      | Removed `alpha 11`, reordered and duplicated `alpha 10`, and duplicated new `beta 2`                              |
| `no-expansion-reorder-repeat-and-remove-only`      | Reordering, repetition, and removal only; existing unsupported `alpha 10` produces no diagnostics                 |
| `expansion-absent-cells`                           | Newly added `gamma 1` with no entries in the synthetic table (`missing-entry`)                                    |
| `expansion-without-table`                          | Newly added `alpha 9` with no table supplied (`tableRevision: null`, `missing-table`)                             |

## Local Vitest command

From the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run --maxWorkers=1 test/browser-expansion-corpus.test.ts
```

This does not modify execution code, external evaluation repositories, or
release thresholds.
