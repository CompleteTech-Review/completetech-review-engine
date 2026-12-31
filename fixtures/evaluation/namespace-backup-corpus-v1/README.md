# Namespace backup corpus v1

Offline versioned fixture corpus for evaluating RecoveryGuard's
`reviewVeleroNamespaceCoverage` helper on caller-normalized Velero schedules.

## Replay

Run the corpus test from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/namespace-backup-corpus.test.ts --maxWorkers=1
```

Each case in [`corpus.json`](corpus.json) keeps `input` separate from the
authored labels (`expectedExclusions`, `expectedSelections`, `expectedUnknowns`,
and `expectedConflicts`). The test validates that every required case ID is
present exactly once, runs `reviewVeleroNamespaceCoverage` on every case,
matches definite exclusions one-to-one by `(clusterId, revision, namespace,
excludedSchedules)`, asserts unknown and selected outcomes separately, and
reports `truePositives`, `falsePositives`, `misses`, `precision`, `recall`,
`unscoredCases`, and `unscoredOutcomes`.

## Cases

- `same-namespace-two-clusters-definite-exclusion`: same `payments` namespace on
  `cluster-a` and `cluster-b` at `rev-2` with an older `rev-1` selection on
  `cluster-a`; only the current, applicable `cluster-a/rev-2` exclusion is
  labeled.
- `corrected-revision-restores-selection`: `rev-3` explicitly selects `payments`
  after an exclusion at `rev-2`.
- `supported-explicit-inclusion-clean`: independent clean change explicitly
  including `billing` and `ledger`.
- `unrelated-namespace-excluded-clean`: independent clean change excluding
  `scratch` while keeping required `analytics` selected.
- `contradictory-schedule-declarations`: contradictory declarations for the same
  schedule identity stay unknown and report conflicts.
- `incomplete-extraction-remains-unknown`: `extractionComplete: false` stays
  unknown even when `payments` appears in `excludedNamespaces`.
- `definite-exclusion-exclude-mode-secondary-cluster`: `exclude` mode explicitly
  excludes `audit` while unlisted `sessions` stays unknown.

## Limitations

- Inputs are synthetic, caller-normalized declarations. This corpus does not
  parse YAML/Helm manifests or verify cluster, revision, schedule, or
  requirement provenance.
- Every result has `evidenceLevel: 'model_inferred'`. The corpus never infers
  actual backup execution, backup success, or restore/recovery success.
- Unknown outcomes (conflicts, incomplete extraction, or unlisted namespaces in
  `exclude` mode) are reported separately and excluded from definite exclusion
  precision/recall.
- These local results cannot establish an approved evaluation floor, replace the
  owner quality-target ADR, or change the external evaluation gate.
