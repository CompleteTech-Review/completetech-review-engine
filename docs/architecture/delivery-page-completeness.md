# Delivery page completeness

`listInternalWithCompleteness` is an opt-in internal seam for callers that need to
know whether the bounded listing reached its end. It shares the parser, request
timeout, cancellation behavior and process-wide active-listing guard with
`listInternal`. Both return only validated delivery metadata; the opt-in result is
`{ deliveries, complete }` and contains neither response payload nor cursor.

The client requests at most three pages. `complete` is true when the final
validated response has no next cursor and false when a validated next cursor is
still advertised after page three. Invalid or repeated cursors reject the entire
listing. A failure on any page also rejects the entire listing, without exposing
metadata accumulated from earlier pages. Duplicate delivery IDs are retained in
page order. The public `listDeliveries` API continues to return its existing array.

The operation `AbortSignal` is carried through response body consumption so
cancellation or timeout stops a pending reader and cancels the stream rather
than relying on transport cooperation alone. The client checks for timeout and
cancellation after transport settlement (cancelling the response body before
inspecting status), during and after body reading, before following a next
cursor, and before releasing either result shape. Error categories (`timeout`,
`cancelled`, `busy`, `http`, `response`, `transport`, `configuration`) and the
single process-wide active-listing guard remain unchanged, and subsequent clean
requests for either app proceed after cleanup completes.

The focused tests use injected transport and synthetic App signing material. They
establish local pagination and result-shape behavior only. No App is installed or
activated, no live GitHub request is made, and no delivery is persisted or
reconciled. Trusted app identity, installation and tenant mapping,
`DeliveryReconciliation` writes, and live operational acceptance remain open for
the GitHub integration/platform owner and the separately authorized persistence
work.
