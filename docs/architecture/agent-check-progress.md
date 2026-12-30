# Optional per-agent check progress

`createAgentCheckProgress` in `packages/review/src/agent-check-progress.ts` advances a confirmed queued specialist check receipt (from `createPerAgentChecks`) through `in_progress` and `completed` using the existing `CheckRunWriter` read and update methods (`get` and `update`).

## Boundaries

- **Explicit enablement and completed specialist:** Requires `enabled: true` and `specialist.status === 'completed'`. Disabled, skipped, failed, and missing inputs are refused before any writer call.
- **Identity verification:** Matches run ID, agent ID, check ID, name (`CompleteTech Review / <agentId>`), `externalId` (`run:<runId>:agent:<agentId>`), dashboard URL, and head SHA against the receipt at construction and against readback before each update. Each update response is verified the same way.
- **Caller-supplied completion payload:** `complete` validates `conclusion` with `CheckConclusionSchema` and `output` with `BoundedCheckOutputSchema`. Conclusion policy stays outside this module.
- **No automatic retry on uncertainty:** Cancellation before dispatch leaves the check in its last confirmed state without marking it uncertain. Any failed or mismatched `update` response moves the instance to `update_uncertain` and blocks further calls until reconciled externally.
- **Aggregate gate independence:** Optional specialist progress never mutates or depends on the aggregate check lifecycle (`CompleteTech Review`).

## Out of scope

- Specialist conclusion policy and output composition
- Persistent send intent and restart reconciliation
- Live GitHub activation or worker wiring
- Public package export changes (internal module only)

## Offline proof

`packages/review/test/agent-check-progress.test.ts` exercises actual `createPerAgentChecks` receipts for successful completion, disabled and skipped cases, swapped agent IDs, stale head SHAs, mismatched check ID/name/URL readbacks, lost update responses, cancellation before and after readback, invalid transition and completion payloads, and aggregate gate independence.
