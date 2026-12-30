# CleanCode result links

`projectCleanCodeResultLinks` is an internal evidence projection for reports
already normalized by `importCleanCodeCi`. The trusted caller supplies the
admitted installation, repository and head, stable report IDs, and a consistent
collection status. Every report must match that exact scope and be one of the
supported tier 1 Clippy, golangci-lint, SonarQube import or SonarCloud import
reports. Duplicate report IDs are rejected, so an association cannot silently
select a different report.

A caller provides independently verified associations from a CleanCode finding
to a report ID and its zero-based normalized result index. The projection checks
that both identities exist and that the index points into that report. Missing
links with reports present are `unrelated`; multiple links are conflicting and
do not produce evidence. A unique link can raise `model_inferred` to
`static_tool`. High severity remains `static_tool`; no result establishes test
reproduction or runtime verification. Evidence details include the exact report
and result identity, tool, rule, severity, path and lines. SARIF message text is
not copied to the projection.

Cards and summaries distinguish incomplete collection, complete absence of
reports, and present reports unrelated to a finding. These states are computed
from the caller's completeness claim and the validated report snapshot. This
module does not authenticate the caller, verify associations, fetch CI data,
accept uploads, or wire product cards; those remain responsibilities of the
trusted integration and product owners. Synthetic Clippy, golangci-lint and
SonarQube cases cover same-named rules, exact indices, stale heads, conflicting
or dangling links, severity ceilings and message canaries. Live CI and customer
configuration are not exercised.
