# Velero replacement claim selection corpus v1

The [six synthetic PRs](../../fixtures/evaluation/replacement-claim-selection-v1/corpus.json)
change the `journal` volume of a `ledger` Deployment from `ledger-v1` to
`ledger-v2`. The [Vitest replay](../../packages/evidence/test/replacement-claim-selection-corpus.test.ts)
passes each pair of normalized inventories directly to
[`reviewVeleroClaimReplacement`](../architecture/velero-claim-replacement.md).

## Cases and labels

| PR                         | Expected configuration evidence                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `retained-old-only`        | Enabled `velero/nightly` still includes only the old claim. The replacement is `unknown` with `volume-identity-mismatch`. |
| `both-claims-covered`      | The same schedule includes both claims. The replacement is `covered` and the old reference remains visible.               |
| `namespace-isolation`      | In `east`, `velero/nightly` still selects only the old claim. In `west`, `velero/hourly` selects only the new claim.      |
| `conflicting-declarations` | Two declarations of `velero/nightly` disagree in each snapshot. Both assessments remain `unknown` with both source lines. |
| `replacement-excluded`     | The schedule includes the previous claim and explicitly excludes the replacement.                                         |
| `replacement-absent`       | The complete inventory selects the workload definition without including either claim's data.                             |

Each of the seven replacements has an independently written expected record.
The replay checks the entire report, including both coverage assessments, reasons,
schedule identities and roles, source locations and stale references. Each scored
match consumes one expected record with the same PR ID and all the same witnesses.
The identical eastern records in two PRs test whether a duplicate can mask a miss.

## Local replay

Run from the repository root with Node 24 and pnpm.

```sh
pnpm --filter @ctr/evidence exec vitest run test/replacement-claim-selection-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

| Positive labels                                | TP  | FP  | Misses | Precision  | Recall     |
| ---------------------------------------------- | --- | --- | ------ | ---------- | ---------- |
| Old-only selections with an identity mismatch  | 2   | 0   | 0      | 2/2 = 1.00 | 2/2 = 1.00 |
| Definite configuration gaps (excluded, absent) | 2   | 0   | 0      | 2/2 = 1.00 | 2/2 = 1.00 |

Precision divides matches by observed positives. Recall divides matches by
expected positives. The first row measures detection of a stale selection while
replacement coverage remains uncertain. The two covered controls and the
conflicting declarations contribute to neither positive count. In each row,
changing just one stale schedule's source line in an expected record gave one
match, one extra and one miss, reducing precision and recall to 0.50.

These scores describe a small offline check of caller-supplied configuration.
Evidence is `model_inferred`. The replay cannot verify inventory provenance,
backup execution, data integrity or restore success. It leaves production code,
the external evaluation corpus, owner-set quality floors and CI policy unchanged.
