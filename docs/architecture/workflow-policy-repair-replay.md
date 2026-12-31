# Workflow policy repair replay

`POST /workflow-versions/validate` returns actionable diagnostic paths while
leaving `valid` and `complete` false for checks that cannot be resolved locally.
The replay suite in `apps/api/test/workflow-policy-repair-replay.test.ts` walks a
synthetic client through sequential repairs against a fixed local policy reader
using Fastify injection.

## Replay command

Run only the replay test suite with a single worker:

```bash
pnpm --filter @ctr/api exec vitest run test/workflow-policy-repair-replay.test.ts --maxWorkers=1
```

## What the replay verifies

1. **Combined initial defects.** A structurally valid synthetic graph
   simultaneously triggers `model_turn_unavailable`, `node_cost_limit_exceeded`,
   and `required_gate_not_before_publisher`. Each diagnostic `path` resolves to
   the expected field inside the submitted document.
2. **One repair at a time.** Correcting the model revision pin removes only
   `model_turn_unavailable`. Lowering `maxCostMicrousd` to the exact configured
   ceiling removes only `node_cost_limit_exceeded`. Reparenting the publisher
   transitively behind the required `budget` gate removes only
   `required_gate_not_before_publisher`.
3. **Invalid graph repair.** Submitting a follow-up edit that points a node at a
   missing dependency yields `graphValid: false` with `invalid_document`, skips
   the policy reader call, and restores `mandatory_gates_unavailable`.
4. **Unavailable checks preserved.** Every response retains
   `tier_mappings_unavailable`, `independence_unavailable`,
   `permissions_unavailable`, and `budget_policy_unavailable`, and keeps `valid`
   and `complete` false.
5. **Authorization and audit boundaries.** Every authorized replay step invokes
   the resolver and records a tenant `allow` audit for `workflow_validate` with
   no security audit events. An unauthorized request without `workflow_validate`
   returns `403`, skips the policy reader, and records a tenant `deny` audit.

## Evidence limits

This suite provides offline evidence using synthetic workflow data, Fastify
injection, a fixed in-memory policy reader, and mocked authorization and audit
stores. It does not validate production policy storage, live identity or
permission resolution, PostgreSQL audit persistence, Temporal execution, or
workflow activation and admission semantics.
