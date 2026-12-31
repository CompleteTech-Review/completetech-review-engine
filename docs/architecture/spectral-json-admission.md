# Offline Spectral JSON observation admission

`admitSpectralJsonObservations` accepts a bounded subset of decoded Spectral
observations and passes it through `buildSpectralChangeEvidence`. Each
observation's `source` identifies the repository document; an absolute source is
accepted only when it is beneath the caller-supplied trusted checkout root.
Sources that are valid repository paths but absent from the reviewed inventory
are omitted by the existing mapper. The Spectral `code` becomes the rule code,
and the logical JSON/YAML `path` is retained separately as `propertyPath`.
Multiple documents may therefore report the same logical property path without
colliding. The existing mapper validates reviewed documents, severity, ranges,
version and changed lines, and converts zero-based range coordinates once.

The adapter accepts at most 1,000 observations, each with at most 64 logical
path segments of at most 256 characters. Source path checks use the shared
repository-relative path validator. Invalid or missing sources, malformed
coordinates, unsupported severities and malformed inputs fail with the generic
`invalid normalized input` error. Output carries the independently supplied
tool version and reviewed-document change attribution. Diagnostic messages,
examples and other payload fields are not copied.

This internal helper does not parse raw Spectral output, run Spectral, select
rules, execute OpenAPI diff, fetch references or authenticate the checkout,
reviewed inventory, version or decoded observations. The caller must establish
those inputs and bind the root and inventory to the intended repository and
revision. The `static_tool` evidence ceiling comes from the existing mapper and
does not prove tool execution or provenance.
