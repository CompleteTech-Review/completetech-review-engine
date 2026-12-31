# Human gate role replay matrix

`packages/core/test/human-gate-role-replay-matrix.test.ts` exercises
`replayHumanWorkflowGate` across every supported required role defined by
`ROLE_KEYS` and `RoleKeySchema` in `packages/core/src/roles.ts`:

- `platform_operator`
- `org_owner_admin`
- `billing_admin`
- `repo_admin`
- `contributor_reviewer`
- `plan_approver`
- `read_only_observer`

All observations use the existing `HumanGateSignal` shape (`{ runId, nodeId,
roleCheck: { role, allowed } }`) with simulated caller-supplied role checks.
Role definitions, role assignment, and authentication are unchanged.

## Scenarios covered per role

For each role in `ROLE_KEYS`, the suite builds a pinned three-node workflow
(`start -> human-gate -> finish`) with `timeoutMs = 100` and serializes the
pending gate state and ledger via `JSON.parse(JSON.stringify(...))` between
observations.

1. **Revoked, mismatched, and cross-run observations before a valid signal.**
   A revoked check (`allowed: false`), a mismatched allowed role, and a valid
   signal targeting another run (`run-other`) with the same node ID
   (`human-gate`) all leave the gate `pending`, retain the original `startedAt`
   and `deadline`, leave the completion ledger unchanged, and keep `finish` in
   `waiting`. A later valid signal strictly before the deadline (`deadline - 1`)
   transitions the gate to `completed`, records `succeeded` for `human-gate`,
   and moves `finish` to `ready`.
2. **Concurrent run isolation on the same node ID.**
   Two independent runs (`run-primary` and `run-other`) share the same workflow
   document and `human-gate` node ID. A valid signal for `run-other` has no
   effect on `run-primary` while completing `run-other` with its own preserved
   deadline.
3. **Valid evidence at and beyond the deadline.**
   After prior revoked and mismatched observations while pending, a valid signal
   arriving exactly at `deadline` or at `deadline + 1` records `incomplete` and
   ledger status `failed`, preserves the original `startedAt` and `deadline`,
   and marks downstream `finish` as `prevented`.
4. **Terminal redelivery.**
   Both `completed` and `incomplete` states remain unchanged when duplicate
   valid, revoked, mismatched, cross-run, or empty observations are redelivered
   against the serialized terminal state and ledger.

## Local verification

Run only this test suite with one worker:

```bash
pnpm --filter @ctr/core exec vitest run test/human-gate-role-replay-matrix.test.ts --maxWorkers=1
```

## Limits of local evidence

This suite verifies pure, deterministic replay inside `@ctr/core` with simulated
`roleCheck` payloads and caller-supplied integer timestamps. It does not prove:

- Authenticated signal intake, fresh authorization lookups, or how a revoked
  role is checked before committing a signal (ADR decision pending in #456).
- Durable wake-up delivery, persistent state serialization, or atomic
  signal/timeout arbitration in the Temporal worker (`#793`).
- Role assignment, RBAC policy grants, or live GitHub/dashboard integration.
- Behavior against real Postgres, Temporal, or S3 services (no Docker in this
  local environment).
