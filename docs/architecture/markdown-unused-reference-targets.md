# Offline Markdown unused reference targets

`findMarkdownUnusedReferenceTargets` compares complete, caller-extracted reference
inventories for a base and head revision. Each inventory is scoped to one document
and contains renderer-normalized definitions, link uses, and image uses. Labels
are case-sensitive and are compared only within matched documents. Optional
old-to-new path mappings let the caller describe document renames explicitly.

A diagnostic is emitted at the head definition when that definition is unique in
both revisions, had at least one supplied base use, and has no supplied head use.
Link and image uses are counted together. Removed definitions, duplicate labels,
and documents whose extraction is incomplete do not produce orphan diagnoses.
Changing a destination or definition location while retaining a use does not
produce a diagnostic.

The helper accepts at most 1,000 documents, rename mappings, or combined entries
(definitions plus link and image uses) per revision; text fields are limited to
2,048 characters and paths to 512 characters. Its lookup work is linear in those
bounded inventories. Paths must be repository-relative slash-separated paths.

The caller must use the same renderer normalization and reference grammar for
both revisions. This helper assumes the renderer's normalized label equality
captures full, collapsed, and shortcut references, and that the supplied link and
image inventories include every use. It does not parse Markdown, crawl files,
make external requests, prove extraction completeness, or delete definitions.
`static_tool` is the evidence ceiling for this offline comparison, not proof that
an extractor ran or that its inventory is complete.
