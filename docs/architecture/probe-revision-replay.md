# Offline probe revision replay

`packages/model-registry/test/probe-revision-replay.test.ts` exercises ordered
synthetic configuration snapshots through `validateProbeRequirementBatch`. Two
aliases first share one exact model and connection target while requiring different
capabilities and context sizes. The replay then increments only the first alias's
connection version and later only its model version.

At each revision, observations for older targets return `missing` for the changed
alias, while the unchanged alias remains eligible. A partial refresh checks each
capability independently: matching tool call and result IDs are required, and the
accepted context count must meet the requested boundary. Evidence for the latest
target restores only checks that pass. Older and otherwise unreferenced observations
remain valid input under the batch contract; they cannot satisfy a different target.

Run this focused offline evidence with:

```bash
pnpm --filter @ctr/model-registry exec vitest run test/probe-revision-replay.test.ts --maxWorkers=1
```

This test proves pure validation behavior for synthetic snapshots and observations.
It does not probe a provider, verify live endpoint behavior, write registry state,
select a tier, or exercise storage and scheduling.
