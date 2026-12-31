# Restart between Security intensive scanner completions

The [preset smoke test](security-intensive-preset-smoke.md) already validates
the synthetic graph and exercises the declared order. The
[restart test](../../apps/worker/test/scanner-join-restart.test.ts) uses the
[same fixture](../../apps/worker/test/fixtures/workflow-security-intensive-v1.json)
and the advisory example's finding IDs, evidence levels and pinned head.

After routing, both Semgrep and CodeQL are ready. The test completes one,
serializes the pinned completion ledger and output map together in memory,
then deserializes them and parses the fixture again. It builds fresh
`dispatchWorkflowNode` inputs and calls `createScannerSpecialistHandlers`
again with new spies. Dispatching the saved node returns `already_completed`.
Only its sibling is ready. The invocation counts show one synthetic scanner
callback before the restart and one for the other scanner afterward.

The test exercises each case with Semgrep first and with CodeQL first.

| Case                  | Expected result                                                                                                                                                                                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sibling succeeds      | Deep receives both scanner outputs. The verifier receives only the deep result, and finish receives only the verifier result. All records and outputs match an uninterrupted run in the same order.                                                                                         |
| First output withheld | The first completion still suppresses repeat work. After the sibling succeeds, both records make deep ready, but dispatch rejects with `Missing dependency output` before invoking it. Restoring the exact saved value under its original node ID allows the same run to match the control. |
| Sibling fails         | Dispatch returns `handler_failed`. The failed record has no output. Replay prevents deep, verifier and finish and preserves the earlier outputs.                                                                                                                                            |

[Dispatch](workflow-node-dispatch.md) checks for a dependency's own key.
The caller remains responsible for the authenticity and integrity of its value.
This test orders the parallel branches serially and simulates a restart from
a complete snapshot. It makes no guarantee about concurrent claims, durable
writes, Temporal recovery or exactly-once execution in production.

No scanner, provider or publisher runs. The test changes no policy, promotes
no evidence and leaves corpus validation and the owner's activation decision open.

Run from the repository root with one test worker.

```sh
pnpm --filter @ctr/worker test --maxWorkers=1 test/scanner-join-restart.test.ts test/security-intensive-preset.test.ts
```
