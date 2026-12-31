# Velero volume data coverage corpus v1

[`fixtures/evaluation/velero-volume-data-corpus-v1/corpus.json`](../../fixtures/evaluation/velero-volume-data-corpus-v1/corpus.json)
is a synthetic offline corpus for `reviewVeleroVolumeCoverage`. The cases cover a
selected workload whose data is omitted, explicit volume exclusion, an included
volume on a disabled schedule, unknown effective data selection, a second active
schedule that covers data, and identically named workloads in separate namespaces.
Each required workload and volume identity has an independent expected status and
supporting workload-definition, covering, and excluding schedule references.

The Vitest suite
`packages/evidence/test/velero-volume-data-corpus.test.ts` matches complete
assessment labels one to one, including namespace-scoped volume identity and every
schedule reference category. A deliberately changed status label fails the same
matcher. The unknown data-selection outcome is marked unavailable and kept out of
the measured precision and recall.

Focused command:

```bash
pnpm --filter @ctr/evidence exec vitest run test/velero-volume-data-corpus.test.ts --maxWorkers=1
```

Recorded result: 6 true positives, 0 false positives, and 0 false negatives across
the conclusive labels; precision is `6 / 6 = 1.00` and recall is `6 / 6 = 1.00`.
The `unknown-volume-data-selection` case is reported separately as unavailable.
These scores describe only this small authored corpus and deterministic offline
helper. They do not establish real-world review quality, successful backups, data
integrity, or recoverability. No Velero cluster, backup, or restore was exercised.
