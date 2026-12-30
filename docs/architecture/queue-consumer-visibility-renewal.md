# Offline queue consumer visibility renewal review

`reviewQueueConsumerVisibilityRenewal` is an internal offline helper in `@ctr/evidence`. It compares caller-normalized `before` and `after` records for one reviewed `headSha`; it is not exported from the package entry point.

Each record is keyed by queue scope and name plus consumer group and name, and includes a revision and source location. A renewal is explicitly `enabled`, `disabled`, or `unknown`. Enabled timing supplies a first renewal delay, recurring interval, initial visibility, renewed visibility, and caller-provided delivery allowance. Durations must use the same unit within a record and across comparable revisions. Arrays are limited to 1,000 entries, keys are strict, duplicate identities are rejected, and each side must use one revision.

The initial margin is initial visibility minus first delay minus delivery allowance. The recurring margin is renewed visibility minus interval minus delivery allowance. A new margin at or below zero is reported with its phase, source, inputs, and exact signed margin. Equality is therefore reported. Existing nonpositive margins are not reported as new. Disabled renewal is distinct from unknown timing; missing records and unknown timing remain explicit observations. Outputs carry `model_inferred` evidence.

This helper analyzes only caller-supplied configuration. It does not establish that a broker applies these values, that a renewal succeeds, or that a message is or will be redelivered. It does not assert broker behavior or runtime outcomes.
