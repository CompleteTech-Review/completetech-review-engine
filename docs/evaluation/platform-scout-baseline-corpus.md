# PlatformScout deterministic baseline corpus v1

This synthetic, independently labeled corpus exercises `checkBrowserSupport` against
a fictional pinned support table (`fictional-support-v1`) and exact resolved fictional
browser targets (`northwind` and `solstice`). It contains no production code changes,
no real or current browser compatibility data, and no Browserslist or version
resolution. Case IDs and literal expected diagnostics in
`fixtures/evaluation/platform-scout-baseline-v1/corpus.json` are versioned at `1`;
use a new version for incompatible changes.

The six cases cover:

- `mixed-change` (`seeded`, `rev-1`): an unsupported `api.beacon-lite` use alongside a
  supported `layout.subpane` use across `northwind@10.0` and `solstice@5.0`.
- `mixed-repair` (`clean`, `rev-2`): replaces `api.beacon-lite` with supported
  `dom.popover-lite` while keeping `layout.subpane`.
- `partial-support` (`seeded`, `rev-3`): covers both `table-partial` and flagged
  support (`support-flags` with `prefix-required`).
- `absent-version` (`seeded`, `rev-4`): queries `northwind@10` when only
  `northwind@10.0` is in the table, confirming `unknown` (`missing-entry`) without
  version coercion.
- `conflicting-row` (`seeded`, `rev-5`): conflicting `supported` and `unsupported`
  rows for `media.frame-hint` on `solstice@4.0`, confirming `unknown`
  (`conflicting-entries`).
- `repeated-uses` (`seeded`, `rev-6`): repeats `api.beacon-lite` twice at line 19 and
  once at line 47, scoring each observation individually.

Run locally from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/platform-scout-baseline-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

Every required case ID must be present with no duplicates or unexpected cases, and an
empty corpus fails. For each case the test verifies `provenance`
(`validatorVersion`, `tableRevision`, and `evidenceLevel: 'static_tool'`) and matches
the complete diagnostic multiset one to one (feature, source coordinates, target,
status, reason and sorted flags). Unsupported uses are scored per location, feature
and target (`repository`, `revision`, `path`, `line`, `feature`, `browser`,
`version`). Unknown and partial observations are scored independently and checked so
they cannot match as known support (`supported`). Precision is
`TP / (TP + extras)` and recall is `TP / (TP + misses)`, with a zero denominator
reported as `null`. A changed feature label produces one extra and one miss
(precision `0`, recall `0`), a duplicated actual diagnostic produces one extra, and
relabeling a partial observation as `supported` produces one extra and one miss.

Measured counts for corpus v1 (15 total diagnostics across 6 cases):

- `unsupported` (location/feature/target): `truePositives: 4`, `extras: 0`,
  `misses: 0`, `precision: 1`, `recall: 1`
- `partial`: `truePositives: 2`, `extras: 0`, `misses: 0`, `precision: 1`,
  `recall: 1`
- `unknown`: `truePositives: 2`, `extras: 0`, `misses: 0`, `precision: 1`,
  `recall: 1`
- `supported`: `truePositives: 7`, `extras: 0`, `misses: 0`, `precision: 1`,
  `recall: 1`

This measures only the local offline deterministic helper on synthetic normalized
inputs. It does not evaluate real browser support tables, Browserslist resolution,
source extraction or authentication, the model, the full PlatformScout specialist,
companion repositories, or live services. `@ctr/evidence#test` in `turbo.json` was
left untouched and does not yet declare
`$TURBO_ROOT$/fixtures/evaluation/platform-scout-baseline-v1/**` as a cache input.
The companion evaluation repository (`completetech-review-evals`), the owner's
quality target ADR (#413), per-agent evaluation floors, regression gates, and CI
policy remain open work for their owners.
