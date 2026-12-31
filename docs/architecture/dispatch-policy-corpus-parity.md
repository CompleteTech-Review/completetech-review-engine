# Synthetic dispatch and policy corpus parity

`apps/worker/test/dispatch-policy-corpus-parity.test.ts` extends the offline
direct-versus-dispatched comparison from `m1-dispatch-parity.test.ts` to a
deterministic matrix where the same synthetic findings are evaluated under
different supported `BlockingPolicy` configurations.

Both the direct baseline and the dispatched workflow path execute the real
`computeAgentDecision` and `mapWorkflowStateToCheck` functions from `@ctr/core`
and compare:

- Full decision and check-mapping parity between direct and dispatched runs.
- Independent expected outcomes, blocking flags, blocking finding IDs, workflow
  states, check conclusions, review events, and `requiresHuman` values.
- Preservation of the pinned `head` and each finding's identity (`id`,
  `fingerprint`, `agentId`, `headSha`, `severity`, `evidenceLevel`, and
  `confidence`).
- Single-execution replay protection (`already_completed` on re-dispatch of the
  `review` node).
- Failure handling when the specialist handler rejects.

## Covered cases

- **Clean baseline**: no findings and a passed required tool stay `non_blocking`
  (`approved` / `success`).
- **Mixed severities and evidence**: the same finding set containing a
  `blocker`/`model_inferred`, a `medium`/`static_tool`, and a
  `low`/`runtime_verified` finding is evaluated under `default`,
  `strict_medium`, `reproduced_only`, `runtime_floor`, and
  `model_inferred_requested` (confirming the `static_tool` effective floor is
  enforced).
- **Policy-only outcome flip**: the same findings (`high`/`static_tool` and
  `info`/`model_inferred`) flip between `blocking` (`changes_requested` /
  `failure`) and `non_blocking` (`approved_with_notes` / `success`) strictly
  from policy changes.
- **Unresolved mandatory tool**: a required tool with status `missing` yields
  `incomplete` (`action_required` / `requiresHuman: true`) when no finding
  blocks, stays `fail_closed` even when `fail_open` is requested with
  `mandatoryAgentAffected: true`, and transitions to `blocking`
  (`changes_requested` / `failure`) when policy makes a finding blocking.
- **Interleaved runs**: repeating the matrix in an interleaved order confirms
  each run matches both its direct baseline and independent expectation without
  policy or fixture leakage or mutation.

## Limits

This is synthetic, in-process evidence for `dispatchWorkflowNode`,
`createScannerSpecialistHandlers`, `computeAgentDecision`, and
`mapWorkflowStateToCheck`. It does not run the production M1 runner, real
scanners or models, persisted ledgers, GitHub, or Temporal. It establishes no
Temporal equivalence, durability, operational concurrency, or live policy
result. The existing pre-Temporal runner remains in place; any migration or
equivalence claim requires separate corpus and Temporal runtime evidence.
