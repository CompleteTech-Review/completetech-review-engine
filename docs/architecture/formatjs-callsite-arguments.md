# FormatJS callsite argument coverage

`correlateFormatJsCallsiteArguments` compares bounded, parsed
`FormatJsMessageObservation` objects with normalized application callsites. A callsite
has an explicitly static message ID or a dynamic-ID marker, a source location, and an
inventory of explicit names in its `values` object. Each caller is evaluated separately,
so two calls to the same message can produce different findings.

The checker requires parsed message input. It compares only argument nodes at the
message root: root selector arguments such as `count` are required, while arguments
inside `plural`, `select`, or `selectordinal` branches are branch-specific and are not
treated as unconditional requirements. A complete empty values inventory means no
arguments were supplied. An incomplete inventory, such as one containing a spread of
unknown shape, yields `unknown-values-shape` without asserting a missing argument.

Diagnostics identify the message ID, missing argument, callsite location, and parsed
message location. Dynamic IDs yield `dynamic-message-id`; they are never inferred from
nearby literals or runtime behavior. Missing observations, unavailable parses, and
unsupported parses have explicit diagnostics. Results are deterministic, versioned
`static_tool` evidence and contain no message text or translations.

The helper reuses `FORMATJS_PARITY_LIMITS` for message tree, ID, argument-name,
location, branch, and diagnostic bounds. Both inputs must be dense arrays of plain,
non-aliased objects. This check does not parse application source, execute code, inspect
runtime values, prove the completeness of caller-supplied inventories, follow dynamic
IDs, or establish that a value has a compatible runtime type. Evidence is limited to
the bounded offline input supplied by the caller.
