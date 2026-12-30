# Migration unique constraint corpus v1

`fixtures/evaluation/migration-constraint-corpus-v1/corpus.json` is a fictional,
offline corpus for `compareMigrationUniqueConstraints`. It contains seven exact,
independently labeled cases: a composite addition, reordered columns, a renamed
constraint, equal table identifiers in separate schemas, a corrected final
migration snapshot, an unsupported expression alongside a valid addition, and an
incomplete inventory alongside a visible candidate addition. No database or SQL
execution is involved.

The Vitest replay in
`packages/evidence/test/migration-constraint-corpus.test.ts` requires exact case
coverage. It compares addition observations one to one by fully scoped table and
sorted column membership, so duplicate or extra observations fail. It checks
migration source coordinates independently against each diagnostic. A deliberately
wrong addition label is rejected by the same matcher. Expected source coordinates
are separately stored in each case's `labels.sourceAttribution` field.

On the six conclusive cases, the recorded harness result is **precision 1.00**
and **recall 1.00** (three true positives, zero false positives, zero false
negatives). The incomplete inventory case is recorded separately as unavailable;
its visible candidate is not counted as a clean pass or in the precision/recall
denominator, and no addition is confirmed. The unsupported expression is scoped to
`app.profiles`, so the independent addition on `app.accounts` remains measurable.

These figures measure only this small authored fixture against the deterministic
comparison helper. They are not a per-agent quality floor, a claim about live
migration parsing, or evidence that source attribution was verified outside the
fixture. Choosing a quality floor and CI regression policy remains an owner decision.
