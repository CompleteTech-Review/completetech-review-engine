# Scheduled health and effective fallback order

`scheduled-health-order.test.ts` joins `createRuntimeProbeSchedule` to the real
`RegistryRuntime` and its synthetic `mock` provider. It runs two complete cycles
over model version 1, version 2 of the same model, and a separate alternative.
The first probe fails and is recorded unhealthy; the next cycle records its
recovery. The schedule is stopped and awaited before the test advances the clock,
which verifies that no more provider or registry calls occur after stop.

The in-memory store captures each runtime `recordProbe` write and translates its
outcome into the health status shape the registry store persists. The fallback
selector receives availability derived from that stand-in's exact `(modelId,
modelVersion)` readback, with explicit synthetic provider fingerprints for the
independence check. Between cycles the test changes the stand-in's version 2
readback to unhealthy, so the second selection demonstrates changed eligibility
as well as version isolation and ordered fallback behavior.

This is simulated registry readback: it proves the runtime-to-store-write and
readback-to-selector composition against an in-memory stand-in, not a database
read after commit or deployed caller wiring. Provider responses, approval and
provider independence are synthetic. It makes no change to provider activation,
scheduling defaults, schema or production selection policy.
