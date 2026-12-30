# Authorized scope Markdown download revalidation

`downloadAuthorizedScopeMarkdown` is an offline authorization boundary around
[`downloadSealedScopeMarkdown`](sealed-scope-markdown.md). Its caller supplies a
request bound to one authenticated GitHub user, tenant, repository, session and
positive draft version, plus readers for the current permission snapshot,
independent verified approval and retained scope. It does not add routes,
authentication setup, database grants or permission policy.

The helper copies the request before invoking any reader. It first requires a
ready, unexpired permission snapshot whose tenant, session and GitHub user match
the request and whose repository list contains the requested repository. It also
requires an approved record for that exact tenant, repository, session and
version, with a non-empty draft ID and a SHA-256 content hash. Any missing or
mismatched result returns `null` before the retained scope is read.

After the retained read and rendering, the helper reads the current snapshot and
approval again. It returns the Markdown only if access still matches and the
approval is still valid for the request with exactly the same draft ID and hash
as before the read. A revoked or expired permission, unavailable snapshot,
changed approval, or missing/mismatched retained scope returns `null`; no draft
text is returned on those paths. Reader errors propagate. Explicit versions
allow an earlier approved draft to be downloaded when its approval and retained
record still match.

This helper relies on trusted readers to resolve the authenticated principal,
current snapshot and independently verified approval correctly. It proves the
in-process before/after check only. Route integration, persistence-level
authorization, revocation behavior across external systems and live acceptance
remain outside this change.
