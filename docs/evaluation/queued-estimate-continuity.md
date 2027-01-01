# Queued estimate continuity replay

This offline replay exercises `createAggregateCheckLifecycle` with a recording
`CheckRunWriter` and a fixed clock. It binds one estimate to one run and head, then
recreates the lifecycle from the accepted check id and status after both the queued
create and the in-progress update. Each resumed transition reads and validates the
same check before it writes.

The queued create includes the estimate presentation when the changed line count is
exactly the automatic limit and when it is one line above. The replay checks the
stable check name, run external id, head, dashboard details URL and output at create,
then checks the in-progress and completed timestamps. Completion writes the composed
final output over the provisional estimate output and retains the accepted check id.

Estimate bindings for another run or head fail before the writer creates anything.
A completion payload for another run is rejected without a read or update. A failed
read at the queued resume boundary leaves the existing check untouched and sends no
update. These cases show the behavior of the offline lifecycle and recording writer;
they do not demonstrate durable worker orchestration or live GitHub acceptance.

Run the focused replay from the repository root:

```bash
pnpm --filter @ctr/review exec vitest run test/queued-estimate-continuity.test.ts --maxWorkers=1
```
