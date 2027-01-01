# Router receipt recovery

`executeRouterStage` in `@ctr/model-registry` enforces the deterministic additive routing
floor even when the acknowledgement for a recorded routing decision is lost.

## Recovery semantics

The stage keys each receipt by tenant, run, snapshot, head SHA, and canonical input
digest, and reads the store before calling token preflight or the model runtime:

1. **Acknowledgement lost after commit.** If `RoutingDecisionStore.record` saves the
   decision and then rejects, hangs until cancellation, or hits the stage timeout, the
   interrupted call returns an incomplete result (`failed`, `cancelled`, or `timed_out`
   with `decision: 'incomplete'`). A subsequent serialized attempt with fresh dependencies
   reads the persisted record, validates it against the trusted routing floor, and replays
   the exact stored agents, depth, and justification with `replayed: true`. No second token
   preflight, model invocation, or store write occurs.
2. **Failure before commit.** If `record` fails before persisting the row, no receipt is
   present on restart. The next serialized attempt runs preflight, invokes the model, and
   records a fresh decision (`replayed: false`).
3. **Damaged record on replay.** Before replaying a stored receipt, the stage recomputes
   the additive floor for the trusted binding and compares the canonical decision. If a
   required agent—whether policy-mandated or classification-selected—is missing from the
   stored record, the stage returns `{ status: 'failed', decision: 'incomplete' }` without
   calling token preflight, the model runtime, or `record`.

## Verification

[`router-receipt-recovery.test.ts`](../../packages/model-registry/test/router-receipt-recovery.test.ts)
exercises these paths offline with a keyed in-memory `RoutingDecisionStore`, serialized
attempts, and deterministic Vitest fake clocks. The fixture covers both policy-mandated
(`policy-required-agent`) and classification-selected (`doc-smith`, `threat-sentinel`,
`trust-keeper`) floor agents alongside an eligible model-proposed addition (`extra-agent`).

## Scope limits

This note and test cover the in-memory recovery contract only. Production database
storage, dashboard projection, and owner decisions about enabling the router remain out of
scope; see [opt-in model routing stage](router-stage.md) and issue #352.
