# Offline cross-document Markdown fragment moves

`validateMarkdownCrossDocumentFragmentMoves` is a private evidence helper for
incoming links that still name a section's previous document and renderer
anchor. Callers provide complete previous and current file inventories, exact
renderer anchor IDs, section locations, and a stable `sectionId` confirmed to
identify the same section in both snapshots. A link is considered retained
when its current destination resolves to exactly one previous section path and
anchor. Identical slugs in other documents do not establish identity.

The helper requires known anchor inventories on both the old and current target
files and verifies that each exact anchor is present. It suggests a relative
path and encoded anchor only when the stable section identity has one current
location and the suggested destination passes `validateInternalDocLinks`.
Diagnostics preserve the old section path and line separately from the current
referring source path and line. Links already updated to the current target are
not reported. Retained compatibility anchors can still be reported as stale
incoming destinations.

Inputs follow the internal link validator's 1,000 item, 512 character path,
2,048 character text, and control-character bounds; section and occurrence IDs
are limited to 256 characters. The helper uses synthetic, caller-extracted
data only. It does not parse or rewrite Markdown, infer heading identities,
fetch external URLs, run tools, authenticate snapshot completeness, or claim
evidence above `static_tool`. It remains private: package exports and runtime
wiring are unchanged.
