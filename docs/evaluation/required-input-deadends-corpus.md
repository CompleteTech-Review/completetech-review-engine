# JourneyWise required-input dead-end corpus v1

`fixtures/evaluation/required-input-deadends-v1/corpus.json` is a small, deterministic evaluation set for `compareJourneyRequiredInputDeadends`. Each case supplies before and head normalized graphs plus independently labeled expected findings. Labels identify the flow, step, action, and missing input; the replay passes only the graph pair to the production comparator.

The corpus covers converging branches with a shared downstream step, a cycle, identically named actions in separate flows, a cleared field restored at its destination, an already-existing dead end, an unreachable branch, and incomplete evidence alongside a complete flow that still produces a result. These examples are synthetic and local. No browser, external service, or live JourneyWise integration is used.

## Matching and score

A predicted finding matches a label only when all four values are equal: `(flowId, stateId, actionId, field)`. Each label can match one prediction. Repeated predictions after that match count as false positives; unmatched labels count as false negatives. Precision is `TP / (TP + FP)` and recall is `TP / (TP + FN)`. For a clean case with no predictions and no labels, both metrics are undefined (`null`); its false positive count is still explicitly asserted to be zero.

The test also checks each reported witness independently: its first state is the flow's declared start, its last state is the labeled step, and every adjacent state pair is a declared transition. The fixture's labels are not supplied to the comparator.

## Current result and limits

The current implementation scores two findings in the shared downstream case and one finding in the mixed completeness case: 3 true positives, 0 false positives, and 0 false negatives overall (precision 1, recall 1). The clean controls produce no findings. Incomplete evidence suppresses findings only for its own flow; the complete unrelated flow remains scored.

This is a compact regression corpus, not a representative estimate of real JourneyWise performance or an owner-approved evaluation floor. The comparator analyzes normalized field availability one field at a time and reports model-inferred results; it does not prove runtime behavior or the joint satisfiability of multiple fields. Expanding the corpus or setting a release floor requires independent labeled examples and an owner decision.
