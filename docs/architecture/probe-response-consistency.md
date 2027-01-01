# Provider probe response consistency

The capability probe snapshots the structured invocation response fields in one
synchronous continuation immediately after `invoke` settles. It validates the
captured text, structured output and usage before parsing the text asynchronously,
then compares the parsed verdict with the validated verdict from that same
snapshot. The receipt counts only the captured invocation usage plus the completed
stream usage.

This prevents a reused or mutable adapter response from mixing observations across
reads or across the parsing boundary. A response with inconsistent fields rejects
through the probe's sanitized invalid output path and cannot produce a receipt.
Existing cancellation, iterator cleanup and stream byte and event limits remain in
force.

The focused offline suite uses a local adapter to exercise single reads, mutation
after response delivery, response reuse during streaming, captured usage accounting
and rejection of mismatched structured output. It does not contact or attest a live
provider.
