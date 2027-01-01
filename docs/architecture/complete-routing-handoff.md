# Complete routing handoff

`recordCompleteRoutingHandoff` is an opt-in worker operation for callers that already
have finalized routing facts. It runs `evaluateAdditiveRouter` on the supplied trusted
floor and proposal, then combines that exact result with trusted risk, policy, tier and
fusion metadata through `recordRoutingDecision` and `CompleteRoutingRecordSchema`.
The operation does not choose risk or tiers, invent a justification, repair a partial
tier map, or infer fusion groups. Missing or invalid final metadata fails before the
store is called.

The caller supplies the trusted tenant, run, snapshot, head and input digest key, plus
the pinned model ID and version and floor depth. These bind the write to its exact run
input and model. The injected `RoutingDecisionStore` remains responsible for durable,
tenant-scoped idempotency and conflicting replay rejection. The worker compares its
acknowledgement with the complete decision and pinned model facts before returning
success; a passive-only or otherwise mismatched acknowledgement is an error.

Existing passive readers remain compatible. `PassiveRoutingRecordSchema` still permits
records that omit optional metadata, while this operation requires a complete record.
It does not change production routing, tier selection, or the database schema.
