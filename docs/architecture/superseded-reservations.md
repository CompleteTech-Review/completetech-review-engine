# Superseded run reservation settlement

The tenant database operation settles reservations for one stored cancelled run and
its expected head. The caller must establish tenant authorization, establish that
the run is stale, cancel and drain all model calls and usage recording, and explicitly
confirm complete usage. Cancellation status alone does not prove those conditions.
The operation locks the run and then its reservations in ID order in one transaction.
It inserts settlements for open reservations using the account currency; the existing
ledger triggers calculate actual usage, overage and released amounts. Previously
closed reservations are returned with their status and any existing settlement ID,
without another charge. Errors roll back the transaction. Concurrent retries serialize
on the run. The caller must reconcile closed rows without settlements separately.

This operation does not cancel calls, prevent a trusted caller from reporting usage
complete too early, prove the current head, schedule work, or initiate payments.
The orchestration owner must integrate and verify cancellation, usage drain and the
trusted authorization boundary before end-to-end release can be claimed. Existing
ledger triggers already implement capped settlement and unused reserve release; this
change uses those rules without adding usage events. No live system was exercised.
