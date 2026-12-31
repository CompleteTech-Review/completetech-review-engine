# Per-agent check restart replay

`packages/review/test/agent-check-restart-replay.test.ts` exercises an interrupted
per-agent check publication across two fresh `createPerAgentChecks` instances joined
by `planAgentCheckResume`, using only a local synthetic writer and in-memory
inventory.

## Simulated restart flow

1. **First attempt**: a fresh `createPerAgentChecks` instance runs against a mixed
   specialist roster containing completed, skipped, missing, and failed agents. A
   recording writer writes each queued check to an in-memory inventory, then loses
   its acknowledgement for one completed specialist.
2. **State capture**: the caller captures `firstAttempt.created` (prior confirmed
   records), `firstAttempt.uncertainAgentId`, and a complete snapshot of the
   recorded inventory.
3. **Reconciliation**: `planAgentCheckResume` evaluates that evidence with
   `inventoryComplete: true` and returns confirmed, unresolved, and remaining
   specialists.
4. **Second attempt**: a second fresh `createPerAgentChecks` instance receives only
   `resumePlan.remainingSpecialists`. Across both attempts, each eligible agent
   receives at most one create request, and confirmed checks are never repeated.

## Scenarios covered

- **Lost acknowledgement partway through a mixed roster**: the writer records the
  queued check before rejecting; `planAgentCheckResume` confirms both the earlier
  acknowledged check and the recorded uncertain check, leaving only unsent
  completed agents for the second instance.
- **Missing uncertain observation**: when the writer rejects before recording the
  check, the uncertain agent is absent from inventory and stays unresolved instead
  of being retried.
- **Conflicting and duplicate external identities**: a mismatched `detailsUrl` on
  an uncertain check or duplicate records sharing the same `externalId` keep those
  agents in `unresolvedAgentIds` and exclude them from the second attempt.
- **Cancellation before the next create**: aborting between creates preserves the
  confirmed snapshot and leaves `uncertainAgentId` unset so the next agent is
  included in the safe remainder; aborting before the first create sends nothing
  and allows a clean restart.
- **Disabled and default settings**: setting `enabled: false` or omitting `enabled`
  produces zero requests and an empty resume plan.
- **Ineligible specialists**: `skipped`, `missing`, and `failed` specialists never
  generate create requests in either attempt or in the resume plan.

## Caller responsibilities

- Persist prior confirmations and `uncertainAgentId` before starting a new attempt.
- Supply a genuinely complete inventory of app-owned checks for the run before
  setting `inventoryComplete: true`; an incomplete listing must not be treated as
  proof that a write did not happen.
- Pass only `resumePlan.remainingSpecialists` to the next `createPerAgentChecks`
  instance.
- Hold any agent in `resumePlan.unresolvedAgentIds` for manual or external
  reconciliation; do not automatically retry it.
- Keep `createPerAgentChecks` disabled by default until activation is explicitly
  enabled.

## Out of scope

This replay is test-only and offline. It does not exercise live GitHub check-run
writes, durable storage, leases, or cross-process coordination. Public check naming
and whether durable retries or failed-but-executed agents should count as having run
remain undecided (issue #393).
