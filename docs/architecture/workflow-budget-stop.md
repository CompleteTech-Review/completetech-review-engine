# Local workflow budget stop

`decideWorkflowBudgetStop` projects an existing `SpendGateDecision` and a caller's
stage snapshot. Every stage has a unique ID, an explicit `required` boolean,
`completed` or `pending` status, and a findings array. Only completed stages may
supply findings. The function validates the gate and findings, preserves completed
findings in stage order, and does not mutate its inputs. Repeating it with the same
snapshot and gate gives the same result.

Findings from AccessFirst, APIShield, ArchGuard, CleanCode, CostWise, DataGuard,
DataSteward, DocSmith, FrontendForge, InfraSentry, ModelGuard, PipelineGuard,
PolicyAudit, RaceWatch, RecoveryGuard, ReleaseGuard, ResilienceGuard,
SignalWatch, SpecTrace, SupplyShield and TestPilot use their specialist schemas.
Other agent IDs use the base finding schema, which removes fields outside that
contract.

When the gate denies the next turn, the outcome is `budget_stopped`, pending
optional stages are `stopped_budget`, and pending required stages remain `waiting`.
Completeness is `incomplete` whenever any required stage remains pending, and
`complete` otherwise. Even an optional-only stop is not approval: its outcome is
still `budget_stopped` and its exhausted budget can be supplied to the existing
agent decision, which cannot return `non_blocking` for exhaustion. With an allowed
gate, pending stages remain `waiting` and the outcome is `continue`, not approval.
Completeness only reflects the stage snapshot; it is not a review decision.

The caller must supply a trustworthy, consistent snapshot and explicitly classify
all relevant required work. This helper does not evaluate graph dependencies, model
calls, stage failures, policy, or publication. A spend gate is a point-in-time
observation, not a claim: atomic reservations, concurrent ledger writes, durable
replay, orchestration, and publication remain separate work. No live services or
paid effects are exercised by this slice.
