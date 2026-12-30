# ReleaseGuard deterministic baseline corpus v1

The six fictional cases in `fixtures/evaluation/release-guard-baseline-v1/corpus.json`
provide literal, independently authored labels for `diffPublicExports`. Seeded
regressions cover exports removed from a subpath, a value export that survives only
as a type, and a definite default removal alongside an unresolved star. Clean cases
cover a stable public alias and a restored export. The remaining case isolates
unresolved-star uncertainty. Repeated export names on different entry points are
scored with package, subpath, name and namespace in the identity. Use a new corpus
version for incompatible case or label changes.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/release-guard-baseline-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test requires the exact case ID set, runs the real helper for each before/after
inventory and matches every full diagnostic to a label one to one. Missing cases,
extra diagnostics, misses and empty clean-case labels are checked. Definite removal
and lost-value diagnostics are scored separately from unresolved-star uncertainty.
The focused run measured 4 true positives, 0 extras and 0 misses for definite
removals (precision 1, recall 1); uncertainty measured 3 true positives, 0 extras
and 0 misses (precision 1, recall 1). A deliberately changed export-name label
produces one extra and one miss, proving label changes fail the score assertion.

This measures the bounded comparison helper on six synthetic normalized inventories.
It does not evaluate package inventory extraction, authenticated snapshots, a model,
the complete ReleaseGuard specialist, real packages or release outcomes. These
counts are not a quality floor or CI policy. The companion evaluation repository,
live evaluation, and any owner decision on a per-agent floor or regression gate
remain open.
