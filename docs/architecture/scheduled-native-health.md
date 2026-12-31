# Scheduled native health recovery evidence

`scheduled-native-health.test.ts` drives the existing `createRuntimeProbeSchedule`
through the real registry runtime and Anthropic native adapter. The vendor endpoint is
intercepted with synthetic responses and a synthetic credential; no live provider,
database or approval is used. Controlled time makes the recorded observation and
freshness boundaries deterministic.

The same exact model revision passes its first probe, becomes unhealthy after an
incomplete stream, then passes a later probe. The test reads the stored observations
and model health after each cycle and calls the ordinary runtime admission path: a
fresh healthy observation admits, the failed observation rejects without sending a
request, and the successful recovery admits again. A second exact revision remains
healthy throughout. The final cycle is stopped while its native request is pending;
stop waits for cancellation and no later tick changes the records.

The schedule delegates every probe to the runtime's existing bounded probe and
cleanup path. This evidence does not alter [ADR 0012](../adr/0012-provider-source-activation-boundary.md),
provider activation, admission policy, effective priority, or retry rules. The
synthetic adapter responses establish local transition behavior only; live provider
conformance, durable PostgreSQL operation and deployed scheduling remain separate
evidence.
