# Reconciliation run binding

`reconcileStripeSubscriptions` binds each call to the validated `runId`, subscriptions,
processor client, sink and optional `AbortSignal` captured at entry. All reconciliation
keys and run details use that run id, and every subscription in the call uses the captured
dependencies and signal. Reassigning fields on the caller's options object while a
processor lookup or sink write is pending has no effect on the in-flight run.

The processor and sink methods are invoked through their captured client objects, which
preserves method receivers. Local claims are copied during validation before any
asynchronous work. Duplicate claim groups retain their deterministic count and digest,
skip processor lookup, and use the same captured run scope as ordinary subscriptions.

Cancellation remains checked before processing subscriptions and after processor or sink
failures. If the captured signal aborts during deferred work, reconciliation stops before
the next external operation. A different signal assigned to the caller's options object
does not replace it.

Regression coverage in `apps/worker/test/reconciliation-run-binding.test.ts` pauses both
the processor and sink with deferred promises, changes caller fields at each pause, and
checks stable keys, attribution, duplicate records, client receivers, cancellation and
replay against the original inputs. This binding contract does not change storage
privileges, event projection or scheduling.
