# Check annotation counting projection

`projectCheckAnnotationCounts` consumes one complete `CheckAnnotationSnapshot` and
delegates normalization and overlap decisions to `reconcileCheckAnnotations`. It
returns only the reconciler's countable result indexes as counted rows. Each row
retains the originating GitHub app, check run and original normalized result index.
The reported count is the length of that counted list.

Unresolved overlap or rule identity is returned in `uncertain` and excluded from
the count. Matching text never establishes duplication or independence. A trusted
upload source may attest that a specific app and run are unrelated to that upload;
the projection itself does not make or verify that attestation. Counted rows retain
the existing `static_tool` evidence ceiling.

Callers must refresh the annotations and normalized SARIF upload lists together,
for the same authorized installation, repository and head, and mark the snapshot
complete only after establishing coverage of all relevant sources. Rebuild and
reevaluate the whole snapshot whenever either list changes. Incomplete snapshots
and mismatched scopes are rejected, so they cannot be interpreted as a clean zero.
The helper performs no live reads, persistence, provenance verification or policy
decision; these remain caller responsibilities.
