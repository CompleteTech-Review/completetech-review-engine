# Compound browser operation corpus

`compound-browser-operation-corpus-v1` is a versioned synthetic replay for
`checkBrowserCompoundFeatureSupport` in `@ctr/evidence`. It supplies four exact
browser targets and a local support table; it does not fetch browser data or
execute browsers.

## Coverage and labels

The `combined-workflow` operation shares `api.shared` and requires `api.alpha`
and `api.beta`. Each prerequisite is supported somewhere in the matrix, but no
target supports the complete operation. `northstar` version `1` fails beta,
`northstar` version `2` fails alpha, and `southstar` has a definite alpha failure
alongside partial beta support. The `shared-feature` operation reuses the shared
prerequisite and has a fully supported target at `eaststar` version `7`.

The matrix also includes conflicting rows for `api.gamma` at `southstar` and an
empty-requirements operation. The conflict remains unknown, and empty
requirements remain unknown for all targets. The replay labels include exact
operation and target identities, plus each blocking prerequisite's feature,
source repository, revision, path and line, status, reason, flags and table
revision.

## Local scoring

`packages/evidence/test/compound-browser-operation-corpus.test.ts` compares the
complete determinate labels one to one. Its local result is 5 true positives, 0
false positives and 0 false negatives: precision `1.00`, recall `1.00`. Eleven
unknown operation-target results are counted separately and are excluded from
both denominators. A deliberately corrupted target label produces one miss and
one extra, demonstrating that the scorer distinguishes both errors. Duplicating
an agreeing support row leaves the replay unchanged.

## Command and limits

Run the replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/compound-browser-operation-corpus.test.ts --maxWorkers=1
```

These metrics describe only this fixed synthetic corpus. They do not establish
real browser compatibility, data freshness, live agent performance or a quality
floor. Production behavior and external evaluations remain unchanged.
