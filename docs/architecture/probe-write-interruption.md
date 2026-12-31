# Probe writes after caller cancellation

`RegistryRuntime` separates the deadline bound on a probe result from completion
of its underlying work. If the caller aborts while `recordProbe` is pending, the
caller receives `cancelled`; a later store acknowledgement cannot turn that
result into a passing receipt. The runtime does not retry or send a compensating
receipt. The store may still have committed the one write it had already
accepted, so cancellation does not mean that an accepted write was rolled back.

Scheduled probes must await `completion` as well as `result`. The completion
promise consumes a late store rejection and drains work registered through the
store completion tracker before it settles. This keeps scheduled work from
overlapping a subsequent cycle while a cancellation-ignoring store operation
remains pending. A late store failure is not exposed as an unhandled rejection
and does not trigger a second `recordProbe` call.

The offline regression fixture in
`packages/model-registry/test/probe-write-interruption.test.ts` uses the
synthetic mock adapter and a controlled store. It interrupts both passing and
failed probe receipt writes, exercises late success and rejection, and overlaps
a distinct tenant and model revision to check receipt identity and usage
isolation. All transports are local and synthetic. Provider activation remains
disabled; these cases establish cancellation and store-work behavior only, in
keeping with [ADR-0012](../adr/0012-provider-source-activation-boundary.md).
