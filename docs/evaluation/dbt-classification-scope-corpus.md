# DataSteward dbt classification scope corpus v1

This synthetic, hand-labeled revision pair replays
`compareDbtModelClassificationLoss` and
`compareDbtColumnClassificationLoss` on normalized inputs from
`fixtures/evaluation/dbt-classification-scope-corpus-v1/corpus.json`. The fixture
contains no warehouse data and does not invoke dbt. The expected observations were
written into the corpus before replaying either comparison helper.

The revision retains `model.shop.customer` while changing its alias from
`customer` to `customer_v2`. At model scope it drops `privacy`, retains `finance`,
and adds `public`. For `model.shop.orders`, model labels `pii` and `regulated`
remain, while the `email` column drops both labels and the sibling
`shipping_address` retains `pii`. This exercises the reverse scope direction:
the model retains a label while one column loses it. The pair also includes a
missing `retired_code` column and unavailable extraction for `model.shop.unknown`.

The model comparison reports its `column-annotations-changed` diagnostic for
`orders` and does not infer model loss from that model's changed columns. Its
labels remain present in both revisions. The unavailable model classification is
reported as unknown. The column comparison independently reports the two known
removed assignments on `orders.email`, and represents the absent column and
unavailable model metadata as uncomparable observations.

## Focused command

From the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/dbt-classification-scope-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Scoring

Losses are matched one to one by `(modelId, scope, columnName, label)`. Scope
scores are reported separately for model and column losses. Replacement labels,
model diagnostics, and column uncomparable observations are scored independently.
A changed expected label produces one false positive and one miss; duplicate
observations cannot consume an expected label more than once.

Measured v1 loss counts:

- Model scope: 1/1 true positives, 0 false positives, 0 misses; precision 1.0,
  recall 1.0.
- Column scope: 2/2 true positives, 0 false positives, 0 misses; precision 1.0,
  recall 1.0.
- Combined losses: 3/3 true positives, 0 false positives, 0 misses; precision
  1.0, recall 1.0.
- Replacements: 1/1; diagnostics: 2/2; uncomparable observations: 2/2. Each
  group has precision 1.0 and recall 1.0.

Changing the first expected loss label to `wrong_label` yields 2 true positives,
1 false positive, and 1 miss (precision and recall 2/3). Adding a duplicate
observation yields 3 true positives, 1 false positive, and 0 misses (precision
3/4, recall 1.0).

## Scope and limits

This measures only the two deterministic comparison helpers on this single
synthetic revision pair. It does not execute dbt, inspect SQL or data, evaluate
the DataSteward specialist or a per-agent quality floor, or create a regression
gate. Those remain open for the owner and downstream work.
