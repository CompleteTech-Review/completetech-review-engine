# Workflow context transform

`transformWorkflowContext` is an internal offline operation for a validated
`context_transform` node and one bounded text source. The caller must authorize
access to the source, verify its provenance, pin the workflow and supply the
binding. Matching tenant, run, head and the sole, distinct predecessor detects
inconsistent claims; it does not establish authorization or provenance. Source
text is limited to 8,388,608 UTF-16 code units. The operation never modifies the
source or performs persistence, scheduling or model dispatch.

`truncate` retains the longest prefix within `maxCharacters` UTF-16 code units
without cutting a surrogate pair. `redact` requires an explicit synchronous,
trusted function; absence, exceptions, non-string results and results exceeding
8,388,608 code units fail closed. The function is responsible for the redaction
policy and deterministic behavior. Its result is subject to the same prefix limit;
there is no built-in redaction policy. Errors contain fixed codes, not source text.

The returned content is separate from immutable metadata containing tenant, run,
head, node and predecessor identity, operation, omitted flag, UTF-8 byte length
and SHA-256 of exactly those UTF-8 output bytes. The omitted flag describes whether
the size limit removed any of the transformed text, not whether a redactor changed
its input. JavaScript's UTF-8 encoding replaces any pre-existing unpaired surrogate
when calculating bytes; callers needing byte-for-byte storage must use that encoding.
Metadata does not contain source content. This is not a durable stage record, and
its digest does not authenticate the source or redactor. Integrating authorization,
persistence and execution remains the responsibility of the workflow runtime.
