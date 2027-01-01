# Opt-in model routing stage

The router stage accepts a server-owned run, snapshot, head, policy, identity, eligible agent list, model reference and budget. Receipt writes require a trusted run binding and a serialized caller. The caller obtains all fields from trusted admission and pinned policy, never from request claims. This component does not authorize callers or wire a live product call. It is opt-in and intended for synthetic use. It does not activate workers or configure providers.

The stage asks the registry runtime for a bounded proposal and evaluates it against the deterministic additive routing floor. It captures `response.usage`, `inputTokens`, and `outputTokens` once before running the positive input, preflight ceiling, output, and safe integer checks against those captured values, so a routing decision can only be recorded from one consistent usage observation. Invalid proposals, invalid or unreadable usage, errors, timeouts and budget overruns leave no routing receipt and return an incomplete result. The floor remains authoritative, including the restricted dependency bot floor. The model's justification is untrusted and must be protected as sensitive data when stored or displayed.

A receipt binds the canonical trusted inputs to the selected model and evaluated decision. The stage reads it before calling the model and revalidates it against the trusted floor. Concurrent callers can both spend before a receipt is written. A caller that needs production spend guarantees must provide a trusted external reservation and serialization mechanism.

## Operator verification and rollback

Apply migration `0066_review_run_routing` before enabling the stage. Limit the service role to tenant-scoped SELECT and INSERT on the new table. The model reference must already exist in that tenant's registry. Keep credentials in the approved resolver and exclude the proposal and justification from logs.

The registry operator integration test admits a synthetic commit snapshot, persists its change classification, registers a mock model, invokes the registry and reads the resulting PostgreSQL receipt. It checks replay, changed-input rejection and cross-tenant isolation. It never needs a live provider key.

To roll back, stop the callers first and revert the application code. Keep populated tables for audit. The down migration requires the table-owning login and an empty table across all tenants. Run it in one transaction. A refusal leaves the rows intact.
