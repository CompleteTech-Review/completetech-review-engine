# SpecTrace scenario setup multiplicity corpus v1

`fixtures/evaluation/scenario-setup-multiplicity-corpus-v1/corpus.json` is a
small synthetic replay for `detectGherkinBackgroundInheritanceLoss`. Its seeded
case gives two stable, same-named scenarios separate Rule memberships. Both
start with two occurrences of `verify-account`; one moves to a new Rule where
one occurrence is replaced by `authorize-order`, keeping that scenario's setup
count constant. The sibling remains in its original Rule and must not be
reported. The expected loss records the exact affected scenario, the second
lost occurrence's source line, and the one authorized issue association.

The clean case moves an equivalent setup identity from a Rule background to the
Feature background while keeping the effective setup and total count intact.
The incomplete case omits Rule membership and is required to return
`inconclusive`; it is outside the metric denominators. Swapping the before and
after scenario array order in the seeded case must preserve both loss and
requirement attribution.

The Vitest replay matches complete loss records and resolved authorized
requirement associations one to one, including case ID. The complete cases
produce 1 true positive, 0 false positives, and 0 misses for both loss and
requirement attribution. Each has precision `1 / (1 + 0) = 1` and recall
`1 / (1 + 0) = 1`. The clean case contributes zero labels and zero observations;
the incomplete case contributes neither to the scoring totals nor the
denominators. Altering the seeded lost occurrence's source line yields 0 true
positives, 1 false positive, and 1 miss (precision `0 / 1 = 0`, recall
`0 / 1 = 0`).

## Local command

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/scenario-setup-multiplicity-corpus.test.ts --maxWorkers=1
```

These labels measure only the offline helper on caller-normalized synthetic
snapshots. They do not validate Gherkin parsing, stable ID extraction, semantic
equivalence of differently identified steps, live requirement authorization, or
production precision and recall. A resolved association is `model_inferred`
traceability and does not prove that a requirement passed. No external dataset,
quality floor, or CI gate is changed.
