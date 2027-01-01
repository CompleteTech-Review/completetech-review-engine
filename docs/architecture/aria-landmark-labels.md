# Static landmark label distinction

`evaluateAriaLandmarkLabels` accepts caller-resolved landmark roles, accessible
names, naming evidence, document identity, grouping scope and source locations.
It does not parse markup, compute accessible names, execute a checker or infer
which landmarks belong together. Names are compared only for the same role in
the same caller-supplied document and group.

An explicitly missing name produces an `unnamed_landmark` diagnostic. Equal
resolved names in one applicable group produce a `duplicate_name` diagnostic
with the source locations in deterministic order. A repeated landmark is
treated as equivalent only when every member supplies the same explicit repeat
identity and content fingerprint. Incomplete name resolution marks the result
incomplete, and roles absent from the supplied versioned mapping are reported
as unmapped without WCAG references.

WCAG references are copied only from the caller's matching role mapping. The
result is capped at Tier 0 `static_tool`; it does not establish conformance,
verify mapping authority, or imply that any tool or runtime check ran. Callers
must resolve names, attest document and grouping scope, supply naming evidence,
and provide reviewed mappings.
