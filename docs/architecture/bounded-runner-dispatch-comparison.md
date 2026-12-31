# Bounded runner and Fast dispatch comparison

`bounded-runner-dispatch-comparison.test.ts` loads the checked-in Fast example,
pins a test copy of its specialist to `MOCK_AGENT`, and validates the resulting
workflow document. It sends the same synthetic `ReviewInput` to
`executeMockStageSequence` and to the Fast graph through
`createScannerSpecialistHandlers` and `dispatchWorkflowNode`. The reviewer handler
returns the bounded stage result through the dispatch handler's V8 snapshot boundary.

Clean, advisory and blocking inputs compare finding IDs, head and decision, then
compose and compare the dry-run review and aggregate check output. The router targets
only the pinned mock reviewer, and no scanner runs. An already cancelled input is
incomplete at the bounded runner; cancellation at the dispatch boundary fails the
specialist and the workflow cannot successfully finish.

This is offline evidence for the bounded mock stage and local dispatcher seam. It
preserves the older hand-written `fast-dispatch-corpus.test.ts` runner. It does not
exercise a Temporal service, activity scheduling, persistence or retries, so it does
not establish Temporal service parity. The mock gateway is deterministic synthetic
behavior, not a live model or scanner.

Run from the repository root after building the worker dependencies:

```sh
pnpm --filter @ctr/worker exec vitest run test/bounded-runner-dispatch-comparison.test.ts --maxWorkers=1
```
