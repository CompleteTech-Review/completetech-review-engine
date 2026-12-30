# Offline Markdown reference resolution

`resolveMarkdownReferences` checks bounded, caller-extracted reference uses and
definitions in a set of documents. The caller supplies labels after applying the
renderer’s label normalization. This lets an extractor represent full, collapsed
and shortcut references without this helper parsing Markdown. Definitions may
appear before or after uses; matching is case-sensitive and scoped to the exact
document path. One matching definition resolves a use, no match is missing only
when extraction is declared complete, and multiple matches are ambiguous. Each
diagnostic identifies the use by document path and line and never returns its
label or a raw destination.

The input is limited to 1,000 uses and 1,000 definitions, 512 characters per
document path and 2,048 characters per normalized label. Paths must be
repository-relative slash-separated paths without empty, dot or parent segments.
Lines must be positive safe integers. Malformed input is rejected with one
generic error. Inputs are not modified and diagnostics follow use order.

The result carries `evidenceLevel: 'static_tool'` as an offline evidence ceiling,
not proof that extraction or any tool ran. The caller must establish extraction
completeness, source authorization and provenance. This helper does not parse
Markdown, create anchors, interpret destinations or make network checks. It
cannot establish that links resolve or that the caller’s extracted inventory is
complete.
