# DataSteward dbt severity coverage corpus v1

The [v1 corpus](../../fixtures/evaluation/dbt-severity-coverage-corpus-v1/corpus.json)
contains five synthetic pairs of normalized dbt test inventories. The suite calls
[`compareDbtTestSeverityDelta`](../architecture/dbt-test-severity-delta.md)
directly and checks its output against independently hand-written labels.

| Case                       | Group       | Expected result                                                                                                                                                                                              |
| -------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `mixed-package-changes`    | Scored      | Both packages downgrade their `orders.status` null check. The billing ID check gets stronger. A changed failure condition digest and a move from billing to sales each prevent comparison of one other test. |
| `unrelated-upgrade`        | Scored      | Sales downgrades its `orders.customer_id` check. Billing upgrades its own check on the same column name, leaving one sales finding.                                                                          |
| `corrected-severities`     | Scored      | Sales restores the error and billing keeps its error. The pair is clean.                                                                                                                                     |
| `unresolved-configuration` | Unavailable | Billing lacks base configuration and sales lacks head configuration. Neither test yields a downgrade.                                                                                                        |
| `partial-head-inventory`   | Unavailable | The visible error-to-warning change is withheld because the head snapshot is incomplete.                                                                                                                     |

## Measured results

Across the three scored cases, the replay found **3 true positives, 0 extras and
0 misses**. Precision was 3/(3+0) = 1 and recall was 3/(3+0) = 1. An unexpected
downgrade on the clean pair would count as an extra. The two unavailable pairs
must emit no downgrades and are excluded from both denominators.

The suite separately matched **5 of 5** `uncomparable` records with no extras
or misses. The mixed pair contributed one `failure-condition-changed` and one
`attachment-changed`. The unavailable pairs contributed two
`unresolved-configuration` records and one `incomplete-head-inventory`.
The labels include the affected side or both attachments where applicable.

Each output consumes one exact label within its case. Downgrade labels include
the full `testId`, package-qualified `modelId`, exact `columnName`, both severities
and `model_inferred` evidence level. Changing just the test, model or column in
the single sales label yields one miss and one extra (precision 0/1, recall 0/1).
Duplicating one of the two mixed findings in place of the other yields one match,
one miss and one extra. The suite also checks unique case IDs, input immutability
and stable results when either inventory is reversed.

## Replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/dbt-severity-coverage-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

This offline evaluation measures the comparison helper on synthetic inputs.
It does not run dbt, access a warehouse, or measure the full DataSteward agent.
Production code, external datasets, CI gates and quality floors are unchanged.
