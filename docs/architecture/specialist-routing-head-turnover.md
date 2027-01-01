# Specialist routing across PR head turnover

`apps/worker/test/specialist-routing-head-turnover.test.ts` replays a pull request whose linked issues change between two pushes. It combines `@ctr/planner`'s `proposeSpecialistsFieldValues` for synthetic Project items with `@ctr/worker`'s `evaluateReferencedIssueSpecialistsPages` using independent injected page readers per head SHA.

## Scenario covered

- **Head 1 (`1111...1111`)** references issue `#101` and closes issue `#202`.
- **Head 2 (`2222...2222`)** keeps referenced issue `#101`, removes closing issue `#202`, and adds closing issue `#303`.
- **Unrelated item `#404`** is present in the synthetic Project proposals and issue-to-item map, verifying it is never requested or routed for either head.
- **Overlapping and baseline agents:** `api-shield` overlaps across issues, `house-style` is already mandatory by policy and assigned to issue `#101`, `threat-sentinel` is unique to removed closing issue `#202`, and `data-guard` is unique to added closing issue `#303`.

## What the replay verifies

1. **Fresh per-head pagination:** Each head issues its own paginated reads scoped solely to its deduplicated linked item IDs (`['item-101', 'item-202']` for head 1, `['item-101', 'item-303']` for head 2).
2. **Exact union against baseline:** Each result's `mandatoryAgents` equals the sorted deduplicated union of the baseline `evaluateRoutingFloor` result plus the specialists of the issues linked to that head.
3. **Out-of-order completion safety:** When head 1's final page finishes after head 2 completes, both results retain their own scope. Neither result leaks into the other: `threat-sentinel` appears only in head 1, and `data-guard` appears only in head 2.
4. **Fail-closed stale association:** Pairing head 2's review binding with head 1's issue associations is rejected by `evaluateReferencedIssueSpecialists` with a binding-mismatch error after pagination completes, returning no routing result.
5. **Fail-closed partial inventory:** Ending head 2's page stream with `item-303` missing is rejected without returning a partial routing result.

## Caller responsibility

`evaluateReferencedIssueSpecialistsPages` evaluates one snapshotted `(binding, associations)` pair and returns `{ tableVersion, mandatoryAgents }` without embedding `headSha` in the returned object. When pushes supersede each other while reads are in flight, **the caller is responsible for choosing the current result** — for example, by tracking the active head SHA or request sequence number, discarding late-arriving results from superseded heads, and cancelling superseded reads via `AbortSignal` where supported.

## Out of scope

This replay is strictly offline with synthetic fixtures and injected page readers. It performs no GitHub API reads or writes and makes no changes to caching, Project field storage, or production admission wiring.
