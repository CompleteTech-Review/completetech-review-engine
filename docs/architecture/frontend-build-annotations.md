# Frontend build check annotations

`projectFrontendBuildAnnotations` projects annotations from TypeScript and framework
build check runs already admitted to a complete `CheckAnnotationSnapshot`. The caller
supplies the trusted app ID and check-run ID selection, the changed-file line map, and
whether build coverage is complete, missing or incomplete. Reconciliation binds runs
and uploads to the same installation, repository and head SHA, and holds ambiguous
overlap or duplicate observations unresolved.

Each countable annotation keeps its app/run identity, diagnostic text, severity, path,
line range and changed-line classification. Its evidence ceiling is `static_tool`.
The projection does not use check conclusions or failure status. A failed build without
a countable annotation therefore cannot reproduce a finding. Cards and summaries
distinguish observed diagnostics from missing checks, incomplete coverage and unresolved
annotations. The companion [`frontend-build-finding-links.md`](frontend-build-finding-links.md)
describes caller-verified finding associations.

Inputs are assumptions supplied by trusted callers: app/run IDs must be selected from
authorized checks on the current review head; the snapshot must cover relevant uploads
and annotations consistently; and changed lines must come from the same head's diff.
The function does not fetch GitHub data, authorize access, establish that a check ran,
decide which check names represent frontend builds, persist evidence, or update a
dashboard. Callers must rebuild the snapshot when its sources change. These properties
have offline unit coverage only; live GitHub selection and caller integration remain
open.
