# Tree-sitter import inventory adapter

`projectTreeSitterImportGraph` and `compareTreeSitterImportCycles` bridge
bounded, caller-extracted tree-sitter import sites to ArchGuard's existing
`compareImportCycles` helper. This offline adapter never parses source code,
loads or runs tree-sitter grammars, reads the filesystem, or claims sandbox
execution.

## Input contract

Each snapshot (`TreeSitterImportInventoryInput`) provides:

- `revision`: a bounded identifier for the snapshot (up to 128 characters,
  `[A-Za-z0-9_./:-]+`).
- `modules`: a dense, duplicate-free inventory of known module identifiers
  (up to 1,000 entries).
- `imports`: a dense list of caller-extracted import sites (up to 10,000
  entries), each containing `module`, `location` (`path`, positive 1-based
  `line`, optional positive 1-based `column`), and an explicit `resolution`:
  - `{ kind: 'internal', target }`: emits a direct edge when `target` is in
    `modules`; otherwise marks `missing_internal_target`.
  - `{ kind: 'external', specifier? }`: explicitly external import, excluded
    from the internal graph and counted in `excludedExternalCount`.
  - `{ kind: 'unresolved_dynamic', specifier? }`: marks
    `unresolved_dynamic_import` so partial data cannot appear cycle-free.
  - `{ kind: 'ambiguous', candidates? }`: validates optional candidate names and
    marks `ambiguous_target`.
- `extractionComplete`: boolean reporting whether caller extraction finished.
- `trusted` / `pinned`: optional booleans recording whether the caller asserts
  the observation came from a trusted, pinned source.

Module and path identifiers are case-sensitive safe relative names up to 512
characters with no empty, `.`, or `..` segments. Malformed values, sparse
arrays, duplicate module names, unsafe identifiers, or oversized inputs throw a
fixed `'invalid tree-sitter import inventory input'` error without echoing
caller data. Extra fields are ignored and never copied into the output.

## Projection and comparison rules

- Resolved internal imports produce deterministic direct edges sorted by
  code-unit order.
- Repeated import sites for the same `(module, target)` edge are collapsed into
  one edge in `modules`, and `collapsedEdgeCount` reports the deduplicated edge
  count.
- Isolated modules with no outgoing or incoming imports are preserved with
  `imports: []`.
- Explicitly external imports are excluded from `modules` and never create
  edges or incompleteness.
- Output order is independent of input ordering for both `modules` and
  `imports`. Inputs are never mutated.
- Any snapshot with `extractionComplete === false`, an `unknown_source_module`,
  a `missing_internal_target`, an `unresolved_dynamic_import`, or an
  `ambiguous_target` sets `complete: false` with `incompleteReasons` ordered
  deterministically.
- `compareTreeSitterImportCycles` feeds `base.modules` and `head.modules` into
  `compareImportCycles` only when both snapshots are complete. Otherwise it
  returns `status: 'incomplete'` with `cycles: null` and both snapshots'
  `incompleteReasons`.

## Provenance and limits

Results always cap `evidenceCeiling` at `'static_tool'`, including for trusted
pinned observations (`trustedPinned: true`). `trustedPinned` is `true` only
when both `trusted` and `pinned` are explicitly `true` (for comparisons, on
both `base` and `head`).

These helpers do not authenticate snapshots, execute grammars in a Tier 0
sandbox, verify pinned tool versions, or claim that tests, drills, or runtime
checks ran. Sandbox execution, pinned tool wiring, manifest updates, and live
normalizer integration remain separate work for their owners.
