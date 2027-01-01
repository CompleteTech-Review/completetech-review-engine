# Decoded markdownlint JSON observations

`normalizeMarkdownlintJsonObservations` adapts decoded markdownlint library results
keyed by file to the existing [Markdown lint evidence normalizer](markdown-lint-evidence.md).
It accepts the reviewed Markdown inventory, changed line ranges, execution origin,
and trusted provenance as separate inputs. It does not run markdownlint or trust
fields embedded in the decoded report as execution claims.

Each diagnostic contributes its 1-based `lineNumber`, the unique canonical `MDnnn`
identifier in `ruleNames`, and (when present) the first column of a validated
two-integer `errorRange`. Other fields, including error context and fix details,
are omitted. Multiple textual aliases are accepted when they identify one
canonical rule; missing or conflicting canonical IDs are rejected.

Result paths must identify inventoried files. Relative paths are repository
relative; absolute paths are accepted only beneath the supplied clean POSIX
`checkoutRoot`. A report must explicitly contain an array for every inventoried
file to establish complete coverage. An explicit empty array means that file had
no diagnostics; an omitted report or file produces unavailable coverage. Unknown
paths, malformed ranges and inputs over the normalizer's file and diagnostic
limits are rejected before evidence is returned. Caller-claimed or model-inferred
origins are rejected by the underlying Tier 0 normalizer.

This adapter is offline and makes no claim that the decoded report is authentic
or complete. The caller remains responsible for establishing the checkout,
inventory and trusted execution provenance.
