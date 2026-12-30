# Mermaid import diagram projection

`projectMermaidImportDiagram` consumes a normalized `MadgeImportSnapshot` and
produces a bounded, deterministic Mermaid `flowchart LR` text projection. It
emits one node per known module (including isolated modules) and one directed
edge per distinct import, preserving `revision`, `toolVersion`, and
`source: 'static_tool'` alongside the diagram and counts.

## Determinism and identifier safety

Modules and deduplicated import targets are sorted by code-unit order so the
same graph produces byte-identical output regardless of input ordering. Diagram
node identifiers are allocated sequentially (`m0`, `m1`, ...) independently of
module names. Distinct modules that share a basename (for example
`packages/api/index.ts` and `packages/web/index.ts`) receive separate
identifiers and full repository-relative labels.

All labels are validated against safe repository-relative path rules
(excluding quotes, backslashes, brackets, semicolons, whitespace, HTML angle
brackets, control characters, and traversal segments) and wrapped in double
quotes (`m0["label"]`) so Mermaid reserved words such as `end`, `subgraph`, or
`flowchart` and safe punctuation cannot alter graph structure.

## Bounds and validation

- At most `1,000` modules (`MERMAID_IMPORT_DIAGRAM_MAX_MODULES`).
- At most `10,000` raw import entries (`MERMAID_IMPORT_DIAGRAM_MAX_EDGES`).
- At most `131,072` UTF-8 bytes of projected diagram text
  (`MERMAID_IMPORT_DIAGRAM_MAX_BYTES`).
- Duplicate module records, invalid labels, non-`static_tool` evidence sources,
  malformed revision/tool metadata, and dangling edges (import targets not
  present as module records) are rejected.

## Scope and limits

This helper is a pure offline text projection. It does not invoke a Mermaid
renderer, emit HTML or Mermaid directives, access the network or filesystem,
authenticate provenance, or change evidence levels. Callers remain responsible
for obtaining and authenticating normalized snapshots and for any downstream
rendering or sanitization.
