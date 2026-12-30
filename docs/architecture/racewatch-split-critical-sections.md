# RaceWatch split critical sections

`compareSplitCriticalSections` compares bounded, caller-normalized check/update pairs in two revisions of one shared state. Each pair identifies its check and dependent update operation, critical section instance, lock identities, source location and state identity. Stable pair, check and update operation identities must match across complete revisions. The inventory is incomplete or identity drift makes the comparison inconclusive.

A finding requires a lock held at both operations before that is no longer common to the check and update after, distinct after critical section instance IDs, and explicit evidence naming a concurrent write to the same state between those operations. An unrelated state, read-only peer, writer outside the interval, or a lock retained by both operations cannot establish the finding. Ambiguous ordering makes the result inconclusive.

Inputs and outputs are bounded and normalized. Duplicate identities, malformed locations, invalid lock sets and invalid records are rejected. Unsupported atomic observations remain inconclusive. Findings preserve caller source locations and are always `model_inferred`; the helper does not parse source, schedule threads, or assert a runtime race. Callers are responsible for identity consistency, completeness and the accuracy of concurrency evidence.
