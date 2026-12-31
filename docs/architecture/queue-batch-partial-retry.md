# Queue batch partial retry review

`reviewQueueBatchPartialRetry` compares caller-normalized queue and consumer retry
configuration for a reviewed head. The queue scope/name and consumer group/name form
the matching identity; revisions and source locations remain attached to each
configuration for attribution.

For a whole-batch failure mode, one persistently failing record can cause each other
record in its batch to be delivered again. The helper computes the maximum possible
extra peer deliveries as `(batch size - 1) × (maximum deliveries - 1)`. Delivery
count includes the initial delivery. A partial retry mode yields zero peer deliveries
because only the failed record is retried. Batch size one and one total delivery also
yield zero. Arithmetic uses `BigInt` and returns exact decimal strings.

A result is `exposure-increased`, `exposure-unchanged`, or `exposure-reduced` only
when both revisions have matching identities and explicit finite settings. Missing
or unknown settings produce `settings-unknown`, an absent baseline produces
`baseline-missing`, and an unlimited delivery count produces
`delivery-count-unbounded`; these cases do not become measured zero. Unknown failure
modes are accepted only as the explicit `unknown` value. Invalid mode values and
malformed normalized inputs are rejected.

Each observation reports the after source location and both contributing settings
and locations when a baseline exists. Evidence remains `model_inferred`: the helper
calculates a configuration bound for one persistent failure. It does not predict
actual traffic, contact a broker, or establish that any record was delivered or
processed more than once.
