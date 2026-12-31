# Dispatch clock callback boundary

`dispatchWorkflowNodeWithObservation` calls the caller-supplied `clock` before it
invokes `dispatchWorkflowNode`. Previously, it parsed `input.document` and built
the observation snapshot before sampling the start clock, but then passed the
original `input` object to `dispatchWorkflowNode`. A clock callback that mutated
`input` could therefore cause dispatch to run a different ready sibling, a different
document/digest/ledger combination, or a mutated nested node config than the one
recorded in the observation.

## Pinned selection before the clock callback

Before calling `clock()`, `dispatchWorkflowNodeWithObservation` now pins together:

- the parsed `WorkflowDocument` (`graph`), which creates fresh objects for the
  document and every nested node configuration;
- the selected `nodeId`;
- the `contentDigest`;
- a shallow copy of `ledger` and its `records` entries, preserving unknown fields so
  strict ledger validation still fails in dispatch.

The observation snapshot captures the copied `run` identity (`tenantId` and
`runId`), the pinned workflow `key`, `version`, and `contentDigest`, and the
validated node `id` and `type`. After the start clock is sampled and validated as
finite, `dispatchWorkflowNode` receives those same pinned values:

```ts
dispatchWorkflowNode({
  ...input,
  document: graph,
  contentDigest,
  ledger,
  nodeId,
});
```

## Boundaries unchanged

`dispatchWorkflowNode` remains responsible for replay validation, event admission
checks, missing-output checks, and dependency isolation via `copyOutput`. Replayed
(`already_completed`), `unavailable`, and rejected dispatches still return no
observation. This change adds no persistence, exporter, or Temporal wiring.
