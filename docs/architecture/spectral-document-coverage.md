# Offline Spectral document coverage projection

`projectSpectralDocumentCoverage` is an internal helper wrapped around
`admitSpectralJsonObservations`. It reconciles admitted Spectral diagnostics
with an explicit inventory of expected API documents and trusted per-document
execution outcomes for a single revision.

## Coverage model

Every expected document is assigned a deterministic status:

- `completed`: the caller reported a completed Spectral execution for the
  document.
- `failed`, `skipped`, or `timed_out`: the caller reported that execution did
  not complete.
- `omitted`: the document was listed in `expectedDocuments` without a matching
  outcome entry.

Overall coverage status is `complete` only when every expected document has
status `completed`. When any document is `failed`, `skipped`, `timed_out`, or
`omitted`, overall status is `incomplete` and the affected canonical paths are
listed in `unlintedDocuments`. An empty diagnostic list therefore never
certifies that skipped, failed, timed-out, or omitted documents were linted.

## Reconciliation and attribution

1. `repositoryRoot`, `expectedDocuments`, and `outcomes` are validated and
   canonicalized with the shared `checkedRepositoryRoot` and
   `repositoryRelativePath` helpers. Absolute paths are accepted only beneath
   the caller-supplied trusted checkout root.
2. Duplicate canonical paths in `expectedDocuments` or `outcomes`, outcomes for
   documents outside `expectedDocuments`, and unsupported status values are
   rejected with the generic `invalid normalized input` error.
3. Observations are passed through `admitSpectralJsonObservations` against the
   canonical expected-document inventory so valid unreviewed sources remain
   omitted, ranges convert once, messages/examples are dropped, and each
   diagnostic keeps its logical `propertyPath` and changed-line attribution
   (`changed_line`, `changed_file`, `unchanged_file`, or `unmapped`).
4. Any admitted diagnostic whose source document is not `completed` is rejected
   with `invalid normalized input`, preventing inconsistent observations from
   appearing on skipped, failed, timed-out, or omitted documents.
5. Output entries and `unlintedDocuments` are sorted deterministically by
   canonical repository path, with identical logical `propertyPath` values kept
   separate per document and summarized in `changeSummary`.

## Bounds and evidence limits

- At most 1,000 expected documents, 1,000 execution outcomes, 1,000
  observations, and 1,000 changed-file entries in dense arrays.
- Raw document paths and observation sources up to 4,096 characters; canonical
  repository-relative paths up to 512 characters.
- Revision identifiers up to 128 characters matching
  `/^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/u`.
- Output carries `evidenceLevel: 'static_tool'` and
  `evidence: { source: 'static_tool', tier: 0 }` at both the projection level
  and each admitted diagnostic, never implying tests, drills, or runtime checks.
- This internal helper is not exported from `@ctr/evidence`. It does not run
  Spectral, add lint rules, execute OpenAPI diff, fetch references, or verify
  provenance of the revision, inventory, tool version, or execution outcomes.
  The caller must supply those trusted inputs.
