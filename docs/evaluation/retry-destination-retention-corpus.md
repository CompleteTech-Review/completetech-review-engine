# JourneyWise retry destination retention corpus

`retry-destination-retention-v1` is a synthetic offline evaluation of
`compareJourneyRecoveryDestinations`. The comparator already supported
first-destination stopping, lost-recovery reporting, cycle-safe traversal,
ordinary-edge exclusion, conditional reachability, and incomparable-policy
handling before this corpus was added. This change supplies the missing
independently labeled replay and measured local result; it does not change the
comparator or set an evaluation floor.

## Matching and replay

The Vitest test runs the production comparator against every fixture case.
Findings match one to one by the tuple `(flowId, errorStateId, violation,
destinationStateId, reachability)`. `destinationStateId` is `null` when a
finding has no destination evidence, as with `lost-recovery`. Matching includes
the recovery origin (`errorStateId`) and exact destination evidence, so a
correct count with the wrong origin, destination, or conditionality fails. An
unmatched finding is a false positive; an unmatched label is a miss. Repeated
observations cannot match the same label twice.

The seven labeled cases cover a wrong first form despite a later route to the
allowed form, loss of every recovery edge, a clean route through a cycle, an
ordinary navigation shortcut, an unchanged pre-existing mismatch, a
conditional wrong destination, and a changed incomparable policy. The clean
cases are explicitly counted for false positives. The policy-change case is
asserted as inconclusive and excluded from the scored label inventory.

Run the focused replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/retry-destination-retention-corpus.test.ts --maxWorkers 1
```

Local synthetic result: 3 true positives, 0 false positives, and 0 misses;
precision is `3 / 3 = 1.00`, recall is `3 / 3 = 1.00`, and the clean-case false
positive count is 0. A deliberately wrong recovery-origin label is verified to
score as one false positive and one miss.

## Limits

The fixture contains caller-normalized graphs and declared policy only. It
does not run a browser or live UI, establish user intent from labels or state
names, validate graph extraction, or estimate production prevalence. Results
are local synthetic coverage, not an owner-approved quality floor or evidence
of live JourneyWise performance. No companion repository or owner-approved
floor was changed.
