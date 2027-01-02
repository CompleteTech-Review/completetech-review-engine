# Workflow model pin rollover

`apps/api/test/workflow-model-pin-rollover.test.ts` exercises
`POST /workflow-versions/validate` across successive changes of one tenant's
`availableModelTurns` snapshot using Fastify injection and an in-memory
`workflowPolicyReader`. It covers offline validation diagnostics only; provider
activation, validation policy and production code are unchanged.

## Covered scenarios

- Multiple `model_turn` nodes share the same provider and model with distinct
  revisions (`provider-a/review-model@rev-1`, `rev-2`, `rev-3`), alongside a
  second provider sharing a revision string (`provider-b/review-model@rev-2`).
- Successive policy reads rotate the single tenant inventory through an initial
  full set, overlapping pins, revision retirement, provider-qualified mismatch,
  rollback, an explicit empty list (`[]`) and an omitted `availableModelTurns`
  field.
- Each response is checked for exact `model_turn_unavailable` paths
  (`['nodes', index, 'config']`) and messages, `graphValid: true`,
  `valid: false`, `complete: false`, the four unavailable-policy diagnostics
  (`tier_mappings_unavailable`, `independence_unavailable`,
  `permissions_unavailable`, `budget_policy_unavailable`) and the absence of
  `mandatory_gates_unavailable`.
- A second sequence reorders the nodes and includes two nodes sharing
  `provider-a/review-model@rev-2`, verifying that diagnostic indices follow the
  document order, both shared-pin nodes fail and recover together, and earlier
  inventories never supply availability to later requests.

## Scope limits

The suite uses local Fastify injection with stubbed authorization, audit and
policy reader ports. It does not verify live policy storage, model registries,
provider activation, or workflow execution admission.
