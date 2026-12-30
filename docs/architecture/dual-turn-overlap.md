# Independent dual concurrent turn overlap

The package-local `runIndependentDualSmoke` runner supports an opt-in
`executionMode: 'concurrent'` option alongside the default `'sequential'` mode.
Existing sequential fixtures and callers keep their current behavior, where
`completionOrder` simulates replay order while callbacks run one after another.

When `executionMode` is `'concurrent'`, the runner:

- Validates the workflow graph, completion order snapshot, execution mode and
  canonical tier selections before dispatching either turn.
- Dispatches both `deep` and `verifier` callbacks concurrently with separate
  shallow copies of the snapshotted pull request input, turning synchronous
  throws into rejected promises so the sibling branch still settles.
- Waits for both turns with `Promise.allSettled`, capturing each branch's own
  `{ vote }` snapshot when it fulfills.
- Re-checks the canonical tier selections after both turns settle and before
  accepting any votes; selection drift (including while the verifier turn is
  pending) aborts the run.
- Rejects ambiguous shared result object references when both concurrent turns
  fulfill with the same object.
- Reuses the existing completion ledger replay and consensus evaluation, so
  disagreement is preserved as unresolved and required turn failure prevents
  consensus and finish.

Run the focused tests with:

```bash
pnpm --filter @ctr/model-registry exec vitest run test/dual-preset.test.ts test/dual-turn-overlap.test.ts --maxWorkers=1
```

This remains an offline synthetic smoke runner with no real inference, workflow
activation, billing or spending. Production execution must still integrate
trusted canonical model selection, authorization, provider fallback revalidation,
runtime isolation and live-provider checks.
