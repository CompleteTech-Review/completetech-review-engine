# Serial dispatch observations

`runWorkflowSerialReplay` accepts an optional `observe: { clock }` option to collect
in-memory stage observations for a single replay invocation. When `observe` is omitted,
the runner calls `dispatchWorkflowNode` directly and leaves `observations` off the
returned result object, preserving the default result shape for existing callers.

When `observe` is supplied, the runner validates `observe.clock` and run identity
length bounds before reading storage, then dispatches each ready node through
`dispatchWorkflowNodeWithObservation` with the pinned `{ tenantId, runId }` identity
and caller-supplied clock.

## Observation shape and persistence separation

Each entry in `result.observations` is returned in execution order for the current
invocation and keeps dispatch execution status separate from checkpoint persistence:

- `dispatch`: the unmodified `WorkflowStageObservation` returned by
  `dispatchWorkflowNodeWithObservation` (`run`, `workflow`, `node`, `startedAt`,
  `finishedAt`, and `status: 'succeeded' | 'failed'`).
- `persistence`: the outcome returned by `commitWorkflowNodeCompletion`
  (`'committed' | 'conflict' | 'acknowledgement_unknown'`).

When a commit returns `conflict` or `acknowledgement_unknown`, the observation for
that node is still included with its actual `dispatch.status` and the corresponding
`persistence` outcome, alongside all earlier observations from the same invocation.
The runner then re-reads authoritative storage into `reconciled` and stops without
retrying or dispatching another node.

Unavailable handlers return no observation from `dispatchWorkflowNodeWithObservation`
and are skipped so ready siblings can proceed. Already-completed nodes are never
dispatched on resume, so they produce no extra observations across step-limited
restarts.

## Timing boundaries

`startedAt` is sampled by the injected clock immediately before node dispatch and
`finishedAt` immediately after dispatch returns. Non-finite start times reject before
a handler can run; non-finite finish times or backwards clocks reject before any
checkpoint commit is attempted. When `observe` is enabled and no nodes are ready on
resume, the clock is not called and `observations` is `[]`.

Clock values are caller-supplied millisecond timestamps; this runner does not read
system time or persist timestamps into the completion ledger.

## Redaction boundaries

Observations contain only bounded run identity (`tenantId`, `runId`), validated
workflow identity (`key`, `version`, `contentDigest`), validated node identity (`id`,
`type`), timestamps, terminal dispatch status, and persistence outcome. Handler error
messages, thrown objects, node configs, input payloads, and output payloads are never
copied into observations. Node identity is captured from the validated document before
dispatch so a handler mutating its node argument cannot alter the recorded identity.

## Non-goals

This change adds no Temporal integration, telemetry export, background flushing, or
ledger schema changes. Observations remain in-memory return values only.
