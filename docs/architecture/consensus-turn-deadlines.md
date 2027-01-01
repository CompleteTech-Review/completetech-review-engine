# Consensus smoke turn deadlines

The package-local offline smoke runners `runIndependentDualSmoke` and
`runTripleConsensusSmoke` now bound each `model_turn` callback by the
`timeoutMs` already configured on that node in the workflow document.

Both runners share the package-private helper `runWithTurnDeadline` in
`packages/model-registry/src/smoke-turn-deadline.ts`. It is not exported from
`@ctr/model-registry`.

## Behavior

- Each branch starts its own timer when that branch callback is invoked, using
  that node's configured `config.timeoutMs`.
  - In sequential dual mode, `verifier` starts its own timer only after `deep`
    settles or expires.
  - In concurrent dual mode and triple consensus mode, each branch tracks its
    own deadline independently.
- Timers are cleared as soon as the branch callback settles (fulfills, rejects,
  or throws synchronously).
- When a deadline expires before the callback settles, the helper rejects with
  a timeout error and the runner routes expiry through the existing failed-turn
  path:
  - `dual-preset.ts` records `null` for that tier so the replay ledger marks the
    node `failed`.
  - `triple-consensus-workflow-smoke.ts` records `{ nodeId: tier, status: 'failed' }`
    in the ledger when expiry occurs.
- Late fulfillments or rejections after expiry are ignored safely and do not
  alter the ledger, trigger unhandled rejections, or allow consensus/finish when
  a required branch stalled.
- Timely sibling branches and concurrent runs retain their own results.
- Selection revalidation, branch input isolation, shared-result-object checks,
  completion ordering, and consensus vote evaluation remain unchanged.

## Verification

Run the focused deadline and smoke tests with one worker:

```bash
pnpm --filter @ctr/model-registry exec vitest run test/consensus-turn-deadlines.test.ts test/dual-preset.test.ts test/dual-turn-overlap.test.ts test/triple-consensus-workflow-smoke.test.ts test/triple-concurrent-run-isolation.test.ts --maxWorkers=1
```

## Limits

This is offline synthetic smoke behavior only. It does not change vendor
selection, retries, live provider cancellation guarantees, authorization, or
production release decisions.
