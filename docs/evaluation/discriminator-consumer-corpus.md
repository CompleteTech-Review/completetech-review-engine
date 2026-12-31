# Discriminator consumer corpus v1

`fixtures/evaluation/discriminator-consumer-corpus-v1/corpus.json` is a small
offline replay for `compareModelOutputBranchRequirements`. Its hand-authored
labels identify each lost guarantee by branch ID, discriminator path and value,
and consumer path. The evaluation uses only the supplied normalized contracts;
it does not decode source schemas or call a model.

The cases cover moving a shared `id` requirement into one branch while the
other branch loses it, making a nested parent optional while retaining its
required leaf, reordered branch alternatives, and a consumer field that was
never required. Keeping `id` required on `invoice` does not mask its loss on
`credit`. The overlapping discriminator value case is inconclusive and is
counted as unavailable rather than treated as a clean result.

The Vitest replay matches complete identities one to one. The two available
positive labels produce local precision **1.00** (2 true positives, 0 false
positives) and recall **1.00** (2 true positives, 0 misses); one case is
unavailable due to overlapping discriminator selections. A deliberately
corrupted label produces one false positive and one miss, for precision and
recall of **0.50**, demonstrating that the scorer catches both an extra and a
missed identity. These are local fixture results, not external evaluation
results or a quality floor.

Run the focused replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/discriminator-consumer-corpus.test.ts --maxWorkers=1
```

Existing comparator coverage remains in
`packages/evidence/test/model-output-branch-requirements.test.ts`.
