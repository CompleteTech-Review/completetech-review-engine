# FrontendForge TypeScript diagnostics

`evaluateFrontendTscDiagnostics` projects an already authenticated snapshot of
TypeScript compiler output. Each project is bound to installation, repository and
head, an exact pinned and executed TypeScript version, and its project configuration
path. Diagnostics retain their numeric compiler code, category, optional normalized
source path and optional span. Project-wide diagnostics without a span are valid.
Source excerpts are not accepted or returned.

Finding links are separately supplied as verified references to a project and
diagnostic index. That project identity prevents diagnostics from different
TypeScript projects being confused when they report the same path and location.
Only a verified link to a compiler error can raise a model-inferred finding to
`static_tool`. Existing stronger evidence is preserved; compiler output never
produces test or runtime evidence. Version disagreement, stale head, wrong
repository, invalid links and malformed bounded inputs are rejected.

The snapshot distinguishes complete successful runs, partial results, missing
output and failed setup. A successful run with no diagnostics reports successful
compilation. Missing output and setup failure have separate availability messages;
partial data is marked incomplete. Empty CI evidence is stated on both card and
summary. This is a pure projection: its caller must authenticate execution, check
freshness, authorize project configuration, and independently verify links. It
does not launch `tsc`, read customer source, fetch CI data, integrate a dashboard,
or change evidence policy beyond the `static_tool` ceiling.
