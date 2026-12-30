# ModelGuard output divisor corpus v1

Replay with `pnpm --filter @ctr/evidence exec vitest run test/output-divisor-corpus.test.ts`.
The corpus keeps expected diagnostics in each case's `expected` field, separate from
results computed by `compareModelOutputMultipleOf`. It covers a smaller replacement
divisor that excludes former values, a newly constrained nested property, nested and
literal dotted paths, a relaxation, an unsupported enum interaction, a corrected
revision, and independent clean changes.

The test scores exact diagnostic objects one-to-one, reports precision and recall for
complete comparisons, counts inconclusive cases as unscored, rejects missing or
repeated case IDs, and checks that a deliberately wrong label fails to match. These
local fixtures only measure this bounded comparator on the listed examples. They do
not establish an approved per-agent floor or change the external evaluation gate;
those require the owner-set target and the external replay/gate dependencies.
