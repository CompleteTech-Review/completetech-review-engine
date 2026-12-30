# Sweep alert behavior when metrics fail

`createSweepReporter` validates each sweep result synchronously. Invalid input
throws before either output is called and clears the previous positive sweep.
For valid input, the reporter captures the admitted count and whether the
complete sweep forms a consecutive positive pair, then updates its in-process
continuity state once. An incomplete sweep clears that state.

The reporter attempts the measurement recorder once for every valid input. If a
positive pair is eligible, it also attempts the alert once, even if the recorder
throws or changes the summary object it received. Either failure rejects the
report promise so the scheduling caller can observe it. If both fail, the
promise rejects with an `AggregateError` containing both failures.

This is an offline callback contract. It does not schedule work, persist
continuity, retry failures, or deliver notifications through an external
service. Continuity belongs to one reporter instance and is lost when that
instance is replaced; durable retries and notification delivery remain outside
this change.
