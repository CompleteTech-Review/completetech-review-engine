# Snapshot input changes corpus v1

This local synthetic corpus evaluates `reviewDbtSnapshotSourceRetargets` in
`packages/evidence/src/dbt-snapshot-source-retarget.ts` against literal labels
authored separately in
`fixtures/evaluation/snapshot-input-changes-v1/corpus.json`. The five synthetic
PRs cover a same-named source retarget across two packages alongside an
unchanged sibling, a source-to-model retarget with matching display names, a
display rename, a metadata-only edit, and a removed snapshot.

Each positive label requires the PR ID, stable snapshot `unique_id`, and both
exact upstream dependency IDs (`beforeDependencyId` and `afterDependencyId`),
even when human-readable labels agree. Every assessment is verified to remain at
`evidenceLevel: "model_inferred"`.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/snapshot-input-changes-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The focused run produced 2 true positives, 0 false positives, 0 misses,
precision 1.00 and recall 1.00. Moving the `source-to-model-retarget` result to
the `display-rename` PR earns no credit for the moved result and produces 1 true
positive, 1 false positive and 1 miss (precision 0.50 and recall 0.50).

This evaluates only the normalized offline helper on five synthetic PRs. It does
not parse dbt manifests, run DataSteward or live model reviews, touch external
corpora, prove historical data loss, or set or alter any owner-set quality floor
or CI regression gate. The companion evaluation repository and owner decisions
on per-agent floors remain open.
