# Recorded replay input errors

`runRecordedEvaluation` snapshots and validates the recording, corpus provenance,
configuration, and runtime provenance before opening the evaluation store. A
malformed or inconsistent recording returns the runtime reason `invalid_input`.
This includes snapshot failures, digest or head mismatches, invalid publication
data, configuration binding failures, and a recorded result bound to another
tenant. The error is a fixed runtime reason; recording contents and exception
details are not returned.

Cancellation and timeout detected during preparation retain their respective
runtime reasons. Once storage begins, store outages return `unavailable`, while
conflict, stale lease, invalid baseline, and busy outcomes keep their existing
meanings. Input validation completes before `begin`, so rejected recordings do
not claim a run or write results. A corrected recording can be retried using the
same run identity if no storage claim was made.

The caller remains responsible for authenticating and authorizing the tenant
and for trusting the offline recording source. This contract does not execute a
provider or change replay scoring or persistence.
