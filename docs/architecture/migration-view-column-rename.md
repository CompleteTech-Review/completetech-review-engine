# Migration view column rename

`compareMigrationViewColumnRenames` compares caller-normalized, complete before
and after public view projection inventories for retained views using
independently supplied stable output identities and explicit one-to-one
correspondence. Views are keyed by exact, case-sensitive `(schema, view)` pairs.

For each retained view, each explicit correspondence entry maps one
`beforeOutputId` to one `afterOutputId`. When the paired output columns have
different exact, case-sensitive `name` values, it emits a `renamed-output`
diagnostic containing:

- `view`: the qualified `{ schema, view }` identity
- `beforeOutputId` and `afterOutputId`: the paired stable output identities
- `previousName` and `nextName`: the old and new public column names
- `previousOrdinal` and `nextOrdinal`: the column ordinals before and after
- `sources`: the normalized migration source coordinates

A rename is reported even when the normalized `type` and `ordinal` remain
unchanged. Pure reorders (same name, changed ordinal) emit no diagnostic.
Swapped names on stable output identities emit one `renamed-output` diagnostic
per renamed output. Adjacent drops and additions without an explicit
correspondence entry are never treated as guessed renames. Added and dropped
views are ignored.

## Input assumptions and bounds

- Both inventories (`before`, `after`) and every view projection must declare
  `complete: true`.
- Within each inventory, `(schema, view)` pairs must be unique.
- Within each view projection, `outputId` values must be unique, `name` values
  must be unique, and `ordinal` values must be unique positive safe integers.
- Every correspondence entry must reference a view present in both `before` and
  `after`, an existing `beforeOutputId` in that view's `before` projection, and
  an existing `afterOutputId` in that view's `after` projection.
- Correspondence must be one-to-one per view: duplicate mappings, one-to-many
  splits, and many-to-one merges are rejected.
- Bounds: at most 1,000 views per inventory, 1,000 columns per view, 100,000
  correspondence entries, 256 characters per identifier or type string, and 100
  unique source references with paths of at most 512 characters and positive
  safe integer line numbers.
- Control characters and empty/whitespace-only strings are rejected. Relative
  parent or dot path segments (`..`, `.`), empty segments, and sparse arrays are
  rejected.
- Diagnostics are deterministically sorted by `(schema, view)`,
  `previousName`, `nextName`, `beforeOutputId`, and `afterOutputId`. Source
  references are sorted by `(path, line)`. Inputs are not mutated.

## Scope and limits

- This helper is internal and offline. It is not exported from `@ctr/evidence`'s
  package entrypoint and executes no tools, sandbox processes, or I/O.
- It accepts and returns source coordinates only; it does not parse, accept,
  store, or return SQL text.
- It does not infer data loss, type compatibility, base-table lineage, view
  renames, query semantics, or authorization.
- The caller is responsible for establishing inventory completeness, stable
  output identity extraction, explicit correspondence, normalization, and
  binding source coordinates to the reviewed head.
- Provenance reports `validatorVersion: "1.0.0"` and
  `maxEvidenceLevel: "static_tool"` as a ceiling; it does not claim that any
  external tool, sandbox, or CI job ran.
