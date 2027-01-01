# Evaluation score aggregate consistency

`aggregateEvaluationScores` admits between one and 32 completed case results. It
captures the input length once, rejects holes, and reads each required primitive
field once into an owned bounded snapshot. Validation and metric accumulation use
that same snapshot, so changing getters or caller mutations cannot make the
aggregate report values different from the ones it validated. Repeated case IDs
and inconsistent case totals remain invalid.

The aggregate retains its existing precision, recall, blocking precision,
clean-case false-block rate, per-case inline-comment average and mean latency
definitions. Token totals are summed, while cost remains `null` with status
`not_measured`. The public signature and stored receipt shape are unchanged.
This is an offline calculation with no storage or provider access.

Regression coverage is in
[`score-aggregate-consistency.test.ts`](../../packages/evaluation/test/score-aggregate-consistency.test.ts):
changing field getters, sparse input, duplicate identities, collection mutation,
an invalid final case, and independently calculated mixed batches in several
orders.
