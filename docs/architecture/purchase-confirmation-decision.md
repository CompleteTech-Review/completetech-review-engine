# Offline purchase confirmation decision

`decidePurchaseConfirmation` takes the server's pending purchase references, a
browser redirect state, and separately supplied trusted observations. A redirect
alone, including success or cancellation, stays pending. A matching confirmed
verified event or authoritative state permits downstream entitlement evaluation;
it does not grant access. Trusted pending and cancellation observations remain
pending or cancelled. All supplied observations must agree on tenant, payer,
product and purchase, and on status. Any mismatch, conflicting status or reuse of
an observation ID for a different source or status is rejected. Identical
repetitions are deduplicated. Because no ordering or freshness is inferred,
conflicting historical statuses require reconciliation upstream.

The decision and stable reason include sorted unique observation IDs for accepted
observations; rejected inputs omit IDs. The caller must persist this summary with
appropriate tenant and purchase context as an audit record. This function writes
nothing, validates only normalized identifiers and enum values, and does not
verify the source's authenticity. The caller must establish trust, attribution,
completeness and freshness before calling it. An empty observation list cannot
establish that no external event exists.

This snapshot calculation provides neither durable idempotency nor concurrency
control. A production integration must atomically revalidate the current purchase,
record the decision and any later access change, and handle concurrent, stale and
out-of-order observations. Verified ingestion, reconciliation, access grants,
processor requests and live tests remain separate work; the current payment
store restrictions are described in [payment events](payment-events.md).
