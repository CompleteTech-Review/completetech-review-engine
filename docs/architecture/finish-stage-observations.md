# Finish stage observations

A `finish` node's execution status and its computed review decision answer two
different questions. `WorkflowStageObservation.status` records whether the
dispatch execution itself finished (`succeeded` or `failed`). The review decision
lives in the dispatch result's `output` (`WorkflowStateDecision`), computed by
core `deriveWorkflowState` from required specialist completeness and the
existing `AgentDecision`.

Callers dispatching a `finish` node through
`dispatchWorkflowNodeWithObservation` must inspect `result.output.state` to act
on the review decision. An observation with `status: 'succeeded'` never means
the pull request was approved.

## Outcome matrix

| Case                                                                               | Dispatch result          | `record.status` | `observation.status` | `output.state`      |
| ---------------------------------------------------------------------------------- | ------------------------ | --------------- | -------------------- | ------------------- |
| Completed pass (all required specialists `completed`, no blocking findings)        | `executed` (`succeeded`) | `succeeded`     | `succeeded`          | `approved`          |
| Completed blocking review (all required specialists `completed`, blocking finding) | `executed` (`succeeded`) | `succeeded`     | `succeeded`          | `changes_requested` |
| Missing required specialist evidence (omitted from `specialistOutputs`)            | `executed` (`succeeded`) | `succeeded`     | `succeeded`          | `incomplete`        |
| Failed required specialist evidence (`status: 'failed'` in predecessor output)     | `executed` (`succeeded`) | `succeeded`     | `succeeded`          | `failed`            |
| Invalid specialist mapping (e.g. conflicts with predecessor configuration)         | rejects (throws)         | none            | none                 | none                |
| Replay of a committed `finish` node                                                | `already_completed`      | unchanged       | none                 | none                |

On replay, `dispatchWorkflowNodeWithObservation` returns
`{ result: { kind: 'already_completed', nodeId: 'finish' } }` with no
`observation` and performs no dependency copies.

## Bounded observation fields

Observations returned for an executed `finish` node contain only the
documented metadata fields:

- `run`: `{ tenantId, runId }`
- `workflow`: `{ key, version, contentDigest }`
- `node`: `{ id, type }`
- `startedAt`: finite millisecond timestamp sampled before dispatch
- `finishedAt`: finite millisecond timestamp sampled after dispatch
- `status`: `'succeeded' | 'failed'` (mirrors `result.record.status`)

No finding content (`id`, `fingerprint`, `title`, `body`, `file`, `headSha`),
specialist payloads, or handler error messages are included in an observation.

## Scope

This matrix is covered offline by
`apps/worker/test/finish-stage-observations.test.ts`. It changes no decision
policy and adds no persistence, exporter, or production workflow registration.
See [workflow stage observations](workflow-stage-observations.md) and
[workflow finish evidence](workflow-finish-handler.md) for the underlying
wrapper and finish handler contracts.
