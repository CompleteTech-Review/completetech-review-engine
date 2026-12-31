# Offline Markdown footnote reference regressions

`compareMarkdownFootnoteReferences` compares caller-extracted footnote uses and
definitions in base and head snapshots. Each use carries a caller-resolved,
stable occurrence ID so a retained reference can be recognized after it moves.
Both snapshots are resolved independently through
`resolveMarkdownReferences`, which matches the caller-normalized label only
within the exact document path. Repeated uses retain separate locations;
duplicate definitions remain ambiguous, and a definition with the same label in
another document does not resolve a use. The comparison reports head references
that were resolved in base but are unresolved in head, plus new head references
that are unresolved. Removed references, including their removed definitions,
are omitted. Findings contain IDs, locations and resolution codes, never labels
or document prose, and are sorted by document path, line and occurrence ID.

Each snapshot declares whether extraction is complete. Missing uses in an
incomplete snapshot carry `incomplete-inventory`; this uncertainty is preserved
in comparison diagnostics. Inputs are limited to 1,000 uses and definitions,
512-character document paths, 2,048-character normalized labels and 256-character
occurrence IDs. Paths and positive line numbers follow the underlying reference
resolver's validation. Occurrence IDs must be unique in each snapshot. The
caller must establish document identity, stable identity mapping, label
normalization and honest completeness. This helper does not parse Markdown,
fetch links or apply renderer-specific normalization. Its `static_tool` evidence
level describes the offline comparison only.
