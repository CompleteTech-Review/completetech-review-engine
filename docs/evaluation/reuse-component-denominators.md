# REUSE component denominators corpus v1

`fixtures/evaluation/reuse-component-denominators-v1/corpus.json` is an offline
synthetic evaluation for PolicyAudit when component ownership overlaps. It feeds
real `evaluateReuseFileCoverage` output into `evaluateReuseComponentCoverage`
and scores exact `(caseId, component, path, missing)` claims separately from
repository-wide unique file denominators.

## Fixture design

Both cases share the same incomplete REUSE scan (`complete: false`, 6 inventory
files, 5 observed files):

- `src/shared.ts` — missing license only, assigned to two components so the
  omission stays visible to both owners without inflating unique file counts.
- `src/cli/entry.ts` — missing copyright only, assigned to `cli`.
- `src/core/engine.ts` and `docs/guide.md` — covered files.
- `scripts/release.sh` — covered file in the REUSE inventory, unmapped in the
  component map (`reuse-file-unmapped`).
- `src/core/pending.ts` — in the REUSE inventory but unobserved in an incomplete
  scan (`unobserved_incomplete`, emits no missing-metadata claim).
- `src/generated/meta.ts` — assigned to `core` but outside the REUSE inventory
  (`outside_reuse_inventory`, emits no missing-metadata claim).

In `overlapping-ownership`, `src/shared.ts` is shared by `core` and `cli`,
leaving `docs` clean (only `docs/guide.md`). In `reassigned-shared-ownership`,
that shared assignment moves from `cli` to `docs` while every repository-wide
unique file count in `summary` stays identical.

## Local replay and scorer check

Run the focused test with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/reuse-component-denominators.test.ts --maxWorkers=1
```

Measured local results across both fixtures:

- Supported missing-metadata claims: **6 true positives**, **0 false positives**,
  **0 false negatives** — local precision **1.00**, recall **1.00**.
- Reordered `inventory`, `observations`, `components`, and per-component `files`
  replay identically.
- Comparing `reassigned-shared-ownership` against `overlapping-ownership` labels
  yields 2 true positives, 1 false positive, and 1 false negative (precision and
  recall **0.67**) even though repository-wide unique totals are unchanged.
- Deliberately changing one expected label yields 5 true positives, 1 false
  positive, and 1 false negative (precision and recall **0.83**); duplicating an
  observed claim yields 1 false positive without reusing a matched label.

## Limits

These counts measure offline attribution on two small synthetic fixtures. They
do not establish legal compliance, license validity, scanner execution,
PolicyAudit agent accuracy, external evaluation scores, or a production quality
floor. External evaluations, production thresholds, and agent behavior are
unchanged. Existing unit coverage remains in
`packages/evidence/test/reuse-component-coverage.test.ts`.
