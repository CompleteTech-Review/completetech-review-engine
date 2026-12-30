# Offline Markdown reference targets

`validateMarkdownReferenceTargets` connects caller-extracted Markdown reference
uses and definitions to the existing internal documentation link validator. A
definition adds its already decoded destination to the normalized label and
location. Labels remain case-sensitive and scoped to the exact document path.
Only uses with exactly one definition in a complete reference inventory have
their destination checked. Missing, duplicate and incomplete definitions remain
reference diagnostics; they do not become missing-file or missing-anchor
diagnostics.

Each broken target diagnostic is attributed to the use's document and line and
includes the definition's document and line for review. Repeated uses are
checked independently. Relative destinations resolve from the use's document,
and exact caller-provided renderer anchor inventories determine fragment
results. External URLs are ignored without fetching. If the reference inventory
is incomplete, even uniquely matched definitions are not checked for targets.

The adapter preserves the resolver's 1,000-use and 1,000-definition bounds,
512-character repository path bound and 2,048-character normalized text bound.
The internal link validator retains its file, link, anchor and destination
bounds. The caller supplies all files and anchors and establishes extraction
completeness, source authorization and provenance. This helper does not parse
Markdown, fetch links, calculate heading slugs or prove the inventory complete;
`static_tool` is an offline evidence ceiling, not proof of execution.
