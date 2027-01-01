# Prometheus alert test duration

`comparePrometheusAlertTestDuration` checks normalized evaluation offsets against the
last supplied sample of each explicitly linked required series. A supplied series
with `sampleCount` samples has its last sample at `startMs + (sampleCount - 1) *
sampleIntervalMs`. Equality is covered. Every timestamp calculation uses `BigInt`,
so valid safe integer inputs cannot wrap during addition or multiplication. An
evaluation at offset zero refers to the normalized test start.

Each evaluation names the series IDs the caller requires. An ID with no series
record is a missing association. A recorded incomplete series and a recorded
intentionally absent series are reported separately; neither is described as a
sample horizon failure. Supplied series are checked independently, so a shorter
sibling can be beyond its horizon while a longer sibling still covers the same
evaluation. Repeated evaluation offsets are preserved.

Input and output are bounded, source file and line are retained, and diagnostics
contain only series IDs and offsets. The helper does not receive expressions or
sample values, parse Prometheus files, run Prometheus or promtool, infer whether an
alert fires, or declare a test failed. `static_tool` is the evidence ceiling for
this offline projection; callers remain responsible for normalized inputs and
their associations.
