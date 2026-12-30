# Bounded capability probe stream progress

The shared provider capability probe limits streamed text to 65,536 UTF-8 bytes
and limits the stream to 65,536 events. The event budget counts every yielded
event, including empty `text_delta` events and the terminal `completed` event.
This keeps immediately resolved empty deltas from extending probe work without
bound while preserving ordinary fragmented text.

Exceeding either limit follows the probe's existing invalid output path. The
probe closes the adapter iterator in `finally`; the result rejects without
producing a capability receipt. The completion-aware entry point also waits for
registered iterator cleanup before its `completion` promise settles.

The focused offline tests use local fake adapters for both entry points. They
cover an over-budget run of empty deltas followed by valid events, the exact
event limit, fragmented Unicode text, and deferred iterator cleanup. They do
not contact or attest a live provider.
