# Velero restore volume selection corpus v1

The [synthetic PR cases](../../fixtures/evaluation/restore-volume-selection-corpus-v1/corpus.json)
exercise [`reviewVeleroRestoreVolumeFit`](../architecture/velero-restore-volume-fit.md)
with caller-normalized inventories and restore plans. Each case has independent,
handwritten labels for every required volume.

PR 41 requires volume `data` on StatefulSet `ledger` with claim `ledger-pvc` in
both `east` and `west`. The first revision selects `vault-a/nightly`. It requests
the east volume, which only `vault-b/nightly` contains, and explicitly excludes
the captured west volume. The repair selects `vault-b/nightly` and includes both
volumes without changing the requirements or inventory.

Clean PR 52 includes both claims of a separate workload. PRs 63 and 64 have
workload metadata and empty volume inventories. Known capture in PR 63 establishes
missing source data. Unknown capture in PR 64 leaves the assessment unavailable.

## Local replay

Run the [evidence test](../../packages/evidence/test/restore-volume-selection-corpus.test.ts)
from the repository root with Node 24 and installed dependencies.

```sh
pnpm --filter @ctr/evidence exec vitest run test/restore-volume-selection-corpus.test.ts --maxWorkers=1
```

The test matches each finding once by case ID, workload namespace, kind and name,
claim name, volume name and reason. Precision counts matches per reported finding.
Recall counts matches per labeled defect. The test checks four `fits` outcomes
and one `unknown` separately. Neither status adds a defect to either denominator.
An empty denominator yields `null`.

| Local result          |  TP |  FP |  FN | Precision |  Recall |
| --------------------- | --: | --: | --: | --------: | ------: |
| `missing-source-data` |   2 |   0 |   0 |   2/2 = 1 | 2/2 = 1 |
| `excluded-by-restore` |   1 |   0 |   0 |   1/1 = 1 | 1/1 = 1 |
| All defects           |   3 |   0 |   0 |   3/3 = 1 | 3/3 = 1 |

Swapping the reasons in PR 41's first revision preserves one finding of each
kind. Both miss their labels, yielding 0 TP, 2 FP and 2 FN for that revision.
The test also rejects duplicate observations and changes to each identity field.

These measurements cover only the offline helper on this fixture. Evidence stays
`model_inferred`. No external service, cluster or restore was invoked. The results
provide no assurance of backup integrity or recoverability. Agent evaluation,
an owner-approved quality floor and a release regression gate remain outside this work.
