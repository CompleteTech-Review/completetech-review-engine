# Adversarial concurrent run isolation

`adversarial-run-isolation.test.ts` exercises two overlapping calls to the
offline `runAdversarialWorkflowSmoke` fixture runner with the same pinned
[workflow document](../examples/workflow-adversarial-v1.json) and identical
finding IDs (`rounding`), but distinct head SHAs, change descriptions, agent
identities, challenger votes, and arbitration outcomes (`veto` vs.
`not_disputed`).

Each injected handler (`primary`, `challenger`, and `arbiter`) is paused behind
deterministic deferred-promise barriers with no sleeps or timers. Stages are
interleaved across both invocations and allowed to finish in both orders
(`alpha-first` and `beta-first`). When each arbiter executes, it attempts to
mutate the `fixture`, `primary` (including `primary.finding`), and `challenger`
copies it received. Each returned result (`status`, `trace`, `graph`,
`primary`, `challenger`, and `outcome`) is compared for strict equality against
its own isolated control run, and the caller's original fixture objects and
parsed workflow document are verified unchanged.

The suite also covers two failure paths alongside a valid sibling invocation:

- An invalid challenger (reusing the primary's `agentId`) stops only the failing
  graph at `challenger`, prevents `arbiter` and `end`, omits the invalid
  challenger assessment, and never calls that run's arbiter while the sibling
  completes normally.
- A rejecting arbiter stops only the failing graph at `arbiter`, prevents `end`,
  retains only that run's valid `primary` and `challenger` assessments, and
  leaves the sibling's completion intact.

Run offline with:

```bash
pnpm --filter @ctr/review exec vitest run test/adversarial-run-isolation.test.ts --maxWorkers=1
```

## What remains unverified

Coverage is limited to the in-process synthetic `runAdversarialWorkflowSmoke`
runner and its injected test handlers. No external models or live providers,
Temporal or durable execution, registry resolution, caller authentication,
consensus policy changes, publication gates, or real product corpus are
exercised. The original Product Spec v1.2 remains unavailable, so exact §14
parity is unverified. Engineering must run the real corpus and integrate trusted
execution and policy before operational use; the owner must decide whether to
ship the Adversarial preset and its availability.
