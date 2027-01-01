# RaceWatch evidence attribution corpus v1

`fixtures/evaluation/race-evidence-attribution-v1/corpus.json` is a small,
independently labeled synthetic corpus for the collection projection in
`assessRaceWatchFindings`. The Vitest replay constructs the scoped observations
and calls the real implementation; it does not emulate the projection or launch
an external race detector.

The positive case puts two similar findings in one snapshot. Separate trusted
fingerprints attribute test observations from multiple tools to one finding and
a runtime observation from another tool to its peer. Controls send each
observation to the other finding, mark a same-fingerprint observation as not
supporting, provide a complete empty inventory, provide an incomplete inventory,
and start with stronger evidence than the observation can add. These exercise
independent fingerprints, tool multiplicity, no-evidence handling, evidence
monotonicity, and the card distinction between confirmed absence and unknown
availability. A mixed-head input is tested as a rejection separately and is not
counted in the score.

Scoring considers only evidence promotions relative to each finding's input
level. A prediction matches a label only when both fingerprint and resulting
evidence level match. Matching is one-to-one, so duplicate predictions could
not consume one expected label more than once. Precision is exact matches over
all predicted promotions; recall is exact matches over expected promotions.
Unchanged findings, including stronger pre-existing evidence, are not positive
labels. Clean-case false positives count any promotion in a control case. The
current corpus yields 3 true positives, 0 false positives, 0 false negatives,
precision 1.0, recall 1.0, and 0 clean-case false positives.

Run the replay from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/race-evidence-attribution-corpus.test.ts --maxWorkers=1
```

This verifies only the deterministic projection against these authored cases.
The observations are synthetic trust inputs, so the result does not validate
detector execution, report ingestion, real-world fingerprint correlation,
authorization, persistence, or publication. The corpus is too small and
constructed to measure live RaceWatch quality or set an evaluation floor.
