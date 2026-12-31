# Consensus dispatch observations

`dispatchWorkflowNodeWithObservation` reports whether a pinned consensus node
executed and whether its handler completed. A successfully evaluated vote can
return `outcome: unresolved` while its stage observation remains `status:
succeeded`; `handler_failed` produces an executed record and a `failed`
observation. The observation contains only run, pinned workflow and node identity,
start and finish clock readings, and execution status. It does not copy finding
text, voter identities, or vote payloads.

The focused test drives `createConsensusNodeHandler` through the dispatch wrapper
with an authenticated fixture roster. It covers an accepted majority, an
unresolved split, abstention, a reproduced blocker that remains blocking despite
dissent, a rejected voter identity, and the no-observation cases for replay and
an unavailable handler. Exact clock values and pinned identities are asserted.

Run locally from the repository root:

```bash
pnpm --filter @ctr/worker exec vitest run test/consensus-dispatch-observations.test.ts --maxWorkers=1
```

This offline unit test establishes the dispatch and handler result/observation
contract for those fixtures. It does not establish runtime persistence or
telemetry export behavior; both remain outside this test.
