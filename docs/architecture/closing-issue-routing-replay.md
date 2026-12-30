# Closing-issue routing offline replay

`apps/worker/test/closing-issue-routing.test.ts` exercises the offline handoff between `@ctr/planner`'s `proposeSpecialistsFieldValues` (now exported from `packages/planner/src/index.ts`) and `@ctr/core`'s `evaluateRoutingFloor`.

## What the replay verifies

1. **Proposal generation and in-memory write:** Approved synthetic per-item specialist assignments and observed Project option IDs produce deterministic field proposals, which are applied to an in-memory field store.
2. **Closing-issue readback and mapping:** Only items linked to issues closed by the supplied PR association are read back, and their option IDs are mapped back to canonical specialist IDs through the trusted fixture mapping.
3. **Additive, deduplicated routing:** Every specialist assigned to a closing issue appears once in the routing floor (even when it overlaps with an area-table selection), and unrelated items remain excluded.
4. **Removal safety:** Removing one or all `Specialists` selections from the closing issue preserves every original mandatory agent from the area table, `mandatory_when` conditions, and effective policy.
5. **Fail-closed checks:** A mismatched `headSha` between `reviewScope` and `linkedIssueObservation.scope` is rejected by `evaluateRoutingFloor`, and an unknown option ID is rejected during trusted mapping readback.

## Out of scope

This test is strictly offline and uses synthetic fixtures. It does not perform GitHub API reads or writes, establish live Project field authorization, verify sandbox acceptance, or wire production admission to Project field observations. Those steps remain open for the owner and Security to authorize and run separately.
