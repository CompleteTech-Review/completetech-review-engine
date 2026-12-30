# CleanCode combined CI replay

`replayCleanCodeCi` composes the offline CleanCode SARIF importer with check
annotation reconciliation. The caller supplies one authorized installation,
repository and head, and supplies application identity separately from trusted
tool provenance for each known check run. Both sources are normalized as static
evidence; this module does not discover runs, access GitHub, promote findings or
connect to customer CI.

The replay reports `available` when a complete inventory contains at least one
report or run, including a clean report with no findings. `empty` means discovery
was complete and neither source contained an observation. `incomplete` means the
caller cannot establish a complete inventory; annotations are then `null` so no
countable indexes can be inferred. Upload findings matching an annotation by
path, lines, message and severity make that run potentially overlapping and its
indexes unresolved. Distinct normalized findings can be counted when the run is
otherwise eligible. Duplicate annotations across eligible runs remain unresolved.

The caller must authenticate scope and independently establish application and
tool provenance. Results are scoped to the supplied head and must be rebuilt when
either source changes. This offline adapter does not prove source freshness,
complete source discovery, tool execution or finding-specific test/runtime
verification.
