# Static `aria-flowto` target inspection

`@ctr/evidence` includes an internal offline helper that inspects explicit
`aria-flowto` ID-reference tokens in caller-normalized document snapshots. It
matches IDs only in the same document and tree scope. ASCII whitespace separates
tokens; each result retains token order within its source attribute and the source
location. Documents, source nodes, and diagnostics are sorted so reordered input
produces deterministic output.

The supported subset reports each target as resolved, missing, duplicate, or
unknown. A complete non-dynamic snapshot permits a missing-target diagnostic;
incomplete snapshots and dynamic content leave unmatched targets unknown. Duplicate
IDs are ambiguous only within the source node's tree scope. Missing and duplicate
targets produce `aria/flowto-target` observations at the source location.

This bounded helper validates normalized input and performs no parsing, browser
execution, or screen-reader testing. A static relationship does not establish that
a reading order is usable, describe focus order, or prove WCAG conformance. Dynamic
content and incomplete inventories can hide destinations. The helper is internal:
it is not exported through the shared package surface or connected to runtime
collection, and it does not change evidence ceilings.
