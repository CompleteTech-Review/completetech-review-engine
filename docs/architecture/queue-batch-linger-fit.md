# Offline queue batch linger fit

`reviewQueueBatchLingerFit` compares one caller-normalized queue batching policy
with the latency policy for each consumer in the same scope and revision. The
queue supplies an explicit maximum collection delay. Each consumer supplies a
delivery latency allowance and either a declared processing bound or an explicit
missing state. Consumer names must be unique within the joined scope and
revision; mismatched scopes and revisions are rejected.

Durations use non-negative safe integer values and the explicit units
`milliseconds`, `seconds`, or `minutes`. The helper converts each duration to
milliseconds with exact integer arithmetic, then compares the full maximum
collection delay plus processing bound with the consumer allowance. A zero
collection delay represents immediate dispatch. Equality fits; only a sum above
the allowance is reported as `possible-overrun`. Missing processing bounds have
their own outcome and are not treated as zero.

Results carry `model_inferred` evidence and safe source coordinates. A possible
overrun describes supplied configuration values, not an observed delivery
failure or measured traffic. Callers must provide normalized queue and consumer
identities, explicit policy revisions, supported units, the actual intended
allowance, and a meaningful processing bound. The helper does not infer broker
defaults, estimate processing time, inspect live traffic, or establish that a
queue or consumer uses the supplied policies.

Focused behavior is covered by
`packages/evidence/test/queue-batch-linger-fit.test.ts`.
