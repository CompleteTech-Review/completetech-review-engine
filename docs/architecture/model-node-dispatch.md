# Offline model node dispatch

`createModelNodeDispatcher` connects the offline workflow dispatcher to the named
review package model-step and transform operations. It accepts a trusted run binding,
base, synthetic executor, deadline, optional cancellation and redactor, and a bounded
in-memory store. Callers must authorize admission and bind the document, digest,
ledger, base and restored material to the same run and immutable graph. Neither a
matching identity nor the admission assertion proves authority or provenance.

The dispatcher captures its settings at construction. The supplied abort signal
remains live. Executors receive the turn request without the dispatcher options as
their JavaScript receiver. Each dispatch keeps its original node ID through cleanup.
Dispatch requests may inherit methods. The dispatcher calls `copyOutput` on the
original request and invokes the router as a standalone callback.

Graph replay and the existing dispatcher check readiness and direct dependency replay
outputs before invoking the handlers. A transform reads only its named predecessor's
content; a continued turn reads only its sole predecessor's model and transcript. A
fresh turn starts with the base alone, even when a dependency has a transcript or
transformed content. The transform's content is available separately for a later
transform, not automatically inserted into a fresh turn's base. Executor results are
validated by the review model step before content is stored. Returned outputs contain
metadata only. Failure, cancellation, a missing restored predecessor, invalid results,
or storage exhaustion produces a failed terminal record and prevents descendants on
replay. Missing replay outputs or invalid graph inputs are rejected by the dispatcher
before a handler runs and do not produce records.

The store counts the UTF-8 JSON bytes of the declared fields it retains, including
nested binding, model and transcript fields. It discards extra fields on restore.
The caller selects a byte limit of at most 8 MiB. The store holds at most 128
entries with at most 1,000 messages per transcript. Restore checks the transcript
length once and ignores messages appended during copying. Restored material is trusted
input, checked for binding consistency, and must originate from the same run and
graph. The reader returns copies. The store is volatile and contains sensitive
material. Callers must handle authorization separately, protect the store, and
atomically persist or restore material with matching replay outputs and terminal
records.
The instance prevents simultaneous or repeated local execution of a node, but cannot
coordinate other instances or survive a crash. Callers must claim and serialize work
and handle external side effects and atomic commits across processes. A noncooperative
executor may continue after cancellation; late results are not stored.

The existing model-step, transform, graph replay and generic dispatch operations and
their individual tests already existed. This offline adapter does not connect worker
startup, providers, Temporal, publication or durable storage. Full stage telemetry
and all node-type acceptance remain open; the original specification is unavailable.
