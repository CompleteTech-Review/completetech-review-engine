# Publisher stage observations

The existing local dry-run publisher can be exercised through
`dispatchWorkflowNodeWithObservation` on a pinned graph. The observation starts
before the publisher handler runs and finishes after the handler returns. A
successful local write produces a `succeeded` observation and bounded COMMENT
receipt metadata. A rejected artifact, a writer exception, or a mismatched
receipt produces a `failed` observation and the dispatch result
`handler_failed`. Handler exception text is not returned in the dispatch result
or observation.

The COMMENT artifact and rejected artifact can be supplied in independent runs
of the same graph. The publisher validates the artifact before writing, so a
rejected event does not call the local writer. Observations contain workflow and
node identity, run identity, timestamps, and status; they omit review bodies,
local paths, and injected exception details.

After a successful publisher record is restored into the completion ledger,
dispatch returns `already_completed`: it does not call the writer again and it
does not emit another observation. A failed publisher record is terminal for
that node but does not count as success for descendants. Graph replay marks
dependent finish work as prevented.

These receipts describe the local dry-run fixture only. `MockReviewPublisher`
writes a local JSON record and is not a GitHub transport, durable production
receipt store, or concurrency-safe writer. The workflow caller still has to
serialize dispatch and atomically persist the terminal record and output. This
exercise does not enable live publication, add event modes, or change
[ADR 0003](../adr/0003-approve-capability.md): v1 remains COMMENT-only with the
aggregate check, and APPROVE remains unavailable.
