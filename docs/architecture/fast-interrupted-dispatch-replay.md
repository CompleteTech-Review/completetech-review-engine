# Fast workflow replay after interruption

`fast-interrupted-dispatch-replay.test.ts` runs the committed Fast example through
the actual `dispatchWorkflowNode` dispatcher and recording router, specialist,
scanner and finish callbacks. For both the clean and synthetic finding fixtures,
the test interrupts after routing and after specialist completion. It serializes
and restores detached completion records and dependency outputs, then resumes on
a new set of callbacks through finish and compares the result with uninterrupted
execution.

The replay checks that completed nodes return `already_completed`, so their
callbacks are not called again. Work performed after the routing stop receives
the pinned `fixture-specialist` identity, manifest `1.0.0` and reviewed head;
the scanner remains idle in every run. A different graph digest is rejected by
the dispatcher, and a failed specialist record prevents finish from being
dispatched. No successful finish can be fabricated from either invalid replay
input.

Run locally from the repository root:

```sh
pnpm --filter @ctr/worker exec vitest run test/fast-interrupted-dispatch-replay.test.ts --maxWorkers=1
```

This is in-process evidence for dispatch and replay using synthetic fixture
data. The serialization step models detached data but does not test durable
storage, atomic persistence, worker crashes, production scheduling, preset
activation, real routing, provider calls, scanner execution or corpus
suitability. The Fast graph remains illustrative and does not establish
mandatory-discipline coverage or production policy.
