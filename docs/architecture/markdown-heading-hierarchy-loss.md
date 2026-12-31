# Offline Markdown heading hierarchy loss

`detectMarkdownHeadingHierarchyLoss` checks whether a retained link still reaches
the same section after that section leaves a caller-declared parent. It is an
internal helper in `@ctr/evidence`.

For example, suppose a caller declares Install as a parent. Both inbound
links to Setup and Linux still work after Setup becomes a sibling of Install.

| Heading | Base level | Head level | Lost ancestor |
| ------- | ---------- | ---------- | ------------- |
| Guide   | 1          | 1          | None          |
| Install | 2          | 2          | None          |
| Setup   | 3          | 2          | Install       |
| Linux   | 5          | 5          | Install       |

The helper reports the links to both sections. Linux keeps its immediate
parent and its own level. Its full ancestor list reveals the change.

## Caller contract

Pass `{ base, head, declaredParentIds }`. Each declared ID selects a heading
whose containment of linked descendants in the base outline should be checked.
An empty list selects none. Each revision supplies two arrays.

- `files` contains unique, canonical, case-sensitive repository-relative POSIX
  paths. Each file's `headings` array lists every heading in strictly increasing
  line order. Each entry has a stable `headingId`, exact renderer `anchorId`
  including any duplicate suffix, one-based `line` and integer `level` from 1
  through 6. Omit the array for an unknown inventory or set
  `headingsComplete` to false for a partial one. An empty complete array
  establishes that the file has no headings.
- `links` contains extracted occurrences with a stable `occurrenceId`, a
  `sourcePath` in that revision's files, one-based `line` and `destination`.
  The caller establishes identity across revisions for both headings and links.
  Repeated labels and matching fragments alone cannot establish correspondence.

Each snapshot allows 1,000 files, 1,000 links and 1,000 total headings,
including partial lists. Up to 1,000 distinct parent IDs can be selected.
Paths are limited to 512 characters, stable IDs to 256 and anchor IDs and
destinations to 2,048. ASCII controls, invalid records, non-positive or unsafe
line numbers, duplicate paths and duplicate heading or occurrence IDs within a
snapshot raise `invalid normalized input`.

## Comparison and diagnostics

Each file starts with an empty stack. Before adding a heading, pop headings
at the same or deeper level. The remaining stack gives its ancestors from the
outermost to the nearest. Gaps in levels add no ancestors. Inserting an
intermediate heading or reordering siblings preserves a declared parent as
long as it remains anywhere on the stack.

The helper joins links by occurrence ID and resolves each destination
independently using [internal link conventions](internal-doc-links.md).
Relative paths start at the referring directory. Fragment-only links stay in
the source file. Queries before the fragment are ignored and path and fragment
are decoded once. A renamed anchor with an updated link qualifies when both
fragments uniquely identify the same stable heading in the same target file.

- `hierarchy-loss` records each affected occurrence once, with base and head
  source paths and lines, both target locations, levels and ancestor IDs.
  `lostParents` lists declared base ancestors that still exist in the file
  but no longer contain the target, with both locations in base outline order.
  The comparison reports the structural change even when a subtree moves
  without a change to the linked heading's own level.
- `inconclusive` identifies the referring locations and target path when either
  outline is unavailable or partial (`unknown-headings`) or a referenced anchor
  matches multiple headings (`ambiguous-anchor`). A known missing target in
  either revision takes precedence and is left to the link checker.

Diagnostics sort by occurrence ID in code unit order. They omit raw
destinations, anchors and prose. The validator version identifies the helper.
The `static_tool` evidence level is a ceiling for the supplied observations.
Callers must establish authorization, revision provenance, completeness and
identity mappings independently. An empty result cannot prove coverage.

## Unsupported cases

The comparison skips unlinked sections, added or removed links, deleted
parents, cross-file target moves, missing or non-fragment targets, invalid or
external destinations and [retargeted links](doc-anchor-retargeting.md).
It cannot establish which edit caused a change or whether the author intended
it. It performs no Markdown parsing, slug generation, renderer alias inference,
filesystem access, site fetching or sandbox execution. It makes no changes
to package exports, the DocSmith manifest or the UI.
