# DocSmith TypeDoc and Sphinx build diagnostics

`evaluateDocSmithBuildDiagnostics` is a private offline producer for already
sanitized TypeDoc and Sphinx diagnostics. The caller supplies a trusted build
identity, its installation, repository and full head SHA, and the independently
established review scope. The producer rejects any mismatch. It does not
authenticate a build or establish that the supplied scope is current.

Each diagnostic contains only a tool, canonical repository-relative document
path, line, optional column and bounded code. No message or raw build output is
accepted. Matching uses the exact document path and line and column, so documents
with the same basename under different roots remain distinct. A diagnostic with
no exact location match is retained in `unmatchedDiagnostics`; it is never linked
to a finding by filename, code or proximity. Repeated identical diagnostics
produce one evidence record.

Complete collection delegates to `evaluateDocSmithCi`. Build failures are
`static_tool` evidence and cannot raise findings to test or runtime evidence.
Passing builds do not produce diagnostic records. A failed collection reports
availability as unknown and preserves any unmatched partial diagnostics. A
complete build with no diagnostics delegates an empty snapshot and reports no CI
evidence available. These states are intentionally distinct.

This helper does not run builds, parse logs, fetch URLs, authenticate CI, discover
builds, prove exact finding causality, publish results or change public exports.
An integration owner must establish tool provenance and current head, supply the
sanitized snapshot, and connect the projection to review cards and summaries.
