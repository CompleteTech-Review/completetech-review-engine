# Offline Markdown reference title loss

`compareMarkdownReferenceTitleLoss` compares two caller-normalized Markdown reference snapshots to observe when an explicit, nonblank link title on a shared reference definition disappears. It is an internal offline helper under `@ctr/evidence` and does not change public package exports or register any new tool.

Uses carry stable occurrence IDs across revisions, exact repository-relative document paths, source lines, normalized reference labels, and optional caller-normalized visible link text. Definitions carry document paths, source lines, normalized reference labels, normalized destinations, and optional explicit link titles. Reference labels match case-sensitively within their exact document path, and resolution reuses `resolveMarkdownReferences`.

A finding is reported only for a retained use present in both snapshots when:

- both snapshots are marked complete,
- the use keeps the same document path, reference label, and visible label (when supplied),
- each snapshot resolves to exactly one definition for that document path and label,
- the normalized destination stays the same, and
- the resolved title changes from a nonblank string to absent, empty, or whitespace-only.

Impacted retained uses are grouped by definition document path and label, preserving before and after definition lines (so moved definitions remain attributed) and sorting groups, affected uses, and unresolved entries deterministically. Equal labels in separate documents remain independent. Unchanged titles, replacement nonblank titles, unused definitions, changed destinations, and changed visible labels do not produce findings.

Missing definitions, ambiguous definitions, and incomplete inventories are reported in `unresolved` with a reason and affected revision side and are never reported as title losses.

## Limits and non-goals

Each snapshot is limited to 1,000 uses and 1,000 definitions, with 256-character occurrence IDs, 512-character repository paths, and 2,048-character labels, visible labels, destinations, and titles. Control characters, invalid paths, duplicate occurrence IDs, and non-positive line numbers throw a generic `invalid normalized input` error.

The helper is strictly offline: it does not parse or render Markdown, fetch destinations, read a checkout, infer author intent, or assign accessibility violations. Callers own extraction provenance, normalization, stable occurrence matching, and inventory completeness. Results are labeled `static_tool`.

## Rollback

Because the module is internal and not re-exported from `packages/evidence/src/index.ts`, rollback is a single revert removing `packages/evidence/src/markdown-reference-title-loss.ts`, `packages/evidence/test/markdown-reference-title-loss.test.ts`, this note, and its changeset.
