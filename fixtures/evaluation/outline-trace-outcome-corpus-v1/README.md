# Outline trace and outcome corpus v1

Synthetic offline fixtures for replaying `analyzeGherkinRowLinkRetargeting` together
with `compareGherkinStepOutcomes`. The corpus checks requirement links and scenario
assertions as independent dimensions. A surviving linked example is not evidence
that its scenario still has a `Then` step. Evidence remains `model_inferred`; no
scenario execution is represented.

## Fixture contract

`corpus.json` contains normalized before and after outline inventories, authorized
targets, explicit row correspondences, normalized scenario steps, and independent
expected labels. Row identity is supplied only by `correspondences`; the replay
does not infer it from titles, values, or order. Target references are checked
against the authorized targets for each revision.

| Case ID | Link label | Outcome label | Purpose |
| --- | --- | --- | --- |
| `linked-example-assertion-lost` | retained | lost | The authorized requirement keeps its linked row while the scenario loses its only `Then`. |
| `moved-row-assertion-retained` | retained | retained | Explicitly corresponding moved row and stable scenario identity both retain their dimensions. |
| `retargeted-row-outcome-unchanged` | removed and added | old target lost, new target retained | Link retargeting does not imply assertion loss for the new target. |
| `ambiguous-row-incomplete-parse` | unknown mapping | inconclusive | Multiple row destinations and an incomplete head parse stay out of determinate scoring. |

## Scoring

The Vitest replay checks exact case IDs and independently scores retained, removed,
and added links; outcome losses; retained outcomes; and inconclusive outcome
labels. Ambiguous row mappings are checked separately. Unknowns never count as
clean or determinate outcomes. Each emitted comparison and outcome is constrained
to `model_inferred`, and the step comparator must report that it does not represent
test execution.

Run from the repository root with one worker:

```bash
pnpm --filter @ctr/evidence exec vitest run test/outline-trace-outcome-corpus.test.ts --maxWorkers 1
```
