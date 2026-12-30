# Removed repository review gates

The owned PostgreSQL test `packages/db/test/removed-repository-review-gates.test.ts`
starts from a provisioned installation control binding and applies a complete
two repository observation. It admits captures for both repositories, then
applies a later complete observation that removes one repository through the
installation lifecycle control store.

The test exercises two existing enforcement points. Snapshot admission refuses
a fresh capture for the removed repository after reconciliation. Review
execution refuses a verified capture admitted before removal, before invoking
the execution callback. A capture for the retained repository can still be
admitted and executed. Replaying the same lifecycle delivery returns the
original transition receipt, leaves the control revision unchanged, and does
not add another audit receipt.

This verifies the database behavior of those admission and execution calls when
scope reconciliation has already committed. It does not verify automatic
delivery or routing, cancellation of work already running, a deployment, or
database policy changes. Initial installation binding remains an operator-owned
precondition; this test provisions it as fixture setup.

Run the owned disposable PostgreSQL case with:

```sh
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db exec vitest run test/removed-repository-review-gates.test.ts --maxWorkers=1
```
