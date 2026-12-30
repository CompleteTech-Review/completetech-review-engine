# Offline Spectral change evidence

`buildSpectralChangeEvidence` maps caller-decoded Spectral diagnostics onto a
reviewed document inventory and the shared changed-line index. It does not run
Spectral, parse documents, resolve external references, decide policy, or expose
a public package export. The caller separately supplies the executed tool
version, inventory paths, normalized diagnostics, and head-relative changed
file ranges.

Each retained record contains the rule identifier, severity, supplied tool
version, normalized location, change relation, and tier-zero `static_tool`
attribution. Spectral severity is an integer from 0 (error) through 3 (hint).
Both range endpoints are zero-based line and character positions; output
converts each coordinate to one-based exactly once. The start line is used to
match the shared changed-line index. A line outside changed ranges in a changed
file is `changed_file`; a reviewed unchanged file is `unchanged_file`.
Diagnostics whose valid path is not in the reviewed inventory are omitted.
Records are sorted by path, start and end position, rule, and severity.
Messages, source excerpts, and extra input properties are never copied.

The inventory and diagnostic arrays are dense and limited to 1,000 items each;
paths are at most 512 characters, rule identifiers 256 characters, and tool
versions 128 characters. The shared changed-line validator bounds its own input
and rejects invalid ranges. Malformed input throws the fixed error
`invalid normalized input`.

Offline tests establish normalization and deterministic projection for supplied
values. They do not establish that Spectral actually ran, that its version or
document inventory is trustworthy or complete, that decoding preserved all
tool output, or that a caller bound the inputs to the correct repository and
revision. Tool execution, external reference handling, provenance
authentication, policy decisions, and integration with APIShield remain caller
or owner responsibilities.
