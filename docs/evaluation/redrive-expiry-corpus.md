# ScaleArchitect redrive expiry corpus v1

This local synthetic corpus evaluates `assessQueueRedriveRetentionFit` in
`packages/evidence/src/queue-redrive-retention-fit.ts` against independently
written expected records for seven synthetic PR scenarios (nine queue policies,
six positive `consumes-retention` labels and three clean `fits` labels).

The cases compare mandatory wait schedules with queue retention and cover:

- exact expiry on the final sequential attempt (`exact-expiry-final-attempt`);
- first unreachable attempt during a later variable overlapping wait
  (`later-variable-wait-unreachable`);
- one millisecond of spare retention (`one-unit-spare-time`);
- single-attempt policies under both `total-attempts-including-initial`
  (`single-attempt-total-fits`) and `retries-after-initial`
  (`single-attempt-retries-consumes`);
- overlapping waits with `delayOverlapsVisibility: true` contrasted against
  sequential clocks on identical waits and delays
  (`overlapping-delay-vs-sequential`);
- equivalent retry-count conventions producing identical total attempts, timing,
  signed headroom, and first unreachable attempt
  (`equivalent-retry-conventions`).

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/redrive-expiry-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test compares exact outputs, checks signed headroom
(`headroomMs - excessMs === retentionMs - earliestRedriveMs`) and
`firstUnreachableAttempt` independently of the overall verdict, and scores
positive labels by case and witness while counting duplicate predictions once per
match.

The focused run produced 6 true positives, 0 false positives, 0 misses,
precision 1.00 and recall 1.00. Duplicating one actual witness yielded 6 true
positives, 1 false positive, 0 misses, precision 6/7 (0.857) and recall 1.00.
Mutating one witness (`firstUnreachableAttempt` from `3` to `2` in
`exact-expiry-final-attempt`) yielded 5 true positives, 1 false positive, 1 miss,
precision 5/6 (0.833) and recall 5/6 (0.833).

This measures only the offline normalized timing check on this small synthetic
corpus. It does not parse live broker or workflow manifests, evaluate external
repositories, run ScaleArchitect prompts or the replay harness, or establish an
owner-set per-agent evaluation floor or CI regression gate. Production code,
external corpora (`completetech-review-evals`), and owner-set floors remain
unchanged.
