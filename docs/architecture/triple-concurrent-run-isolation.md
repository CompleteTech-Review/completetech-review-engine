# Triple consensus concurrent run isolation

`triple-concurrent-run-isolation.test.ts` exercises two overlapping calls to the
offline `runTripleConsensusSmoke` fixture with the same parsed workflow document.
The six turn callbacks are held behind deterministic deferred promises, receive
distinct PR markers, and settle in both normal and reverse tier order. Separate
canonical selection readers are counted for each invocation. One invocation's
selection changes after dispatch and before its final read; it rejects while the
other invocation retains its own selection snapshot and completes independently.

The paired run's ledger, consensus result, graph completion and finish state are
compared with an isolated run under the same branch outcome and completion order.
Cases cover unanimous votes, a missing vote, abstention and a rejected turn. A
subsequent clean invocation must still reach finish. These assertions establish
isolation for this in-process synthetic smoke implementation, including the PR
input supplied to each branch and each call's own selection callback.

Run offline with:

```bash
pnpm --filter @ctr/model-registry exec vitest run test/triple-concurrent-run-isolation.test.ts --maxWorkers=1
```

Coverage is limited to the synthetic runner and its callback wiring. No provider,
workflow interpreter, durable worker, authorization path, production canonical
selection reader, or GitHub execution is exercised. The suite proves no live
vendor approval or production concurrency guarantee.
