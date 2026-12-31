# Migration sequence ownership

`compareMigrationSequenceOwnership` compares caller-normalized, complete before
and after qualified sequence inventories to detect lost or transferred column
ownership on retained sequences. It reuses `ColumnIdentity` and
`MigrationSource` from `migration-column-delta.ts`.

Identities use exact, case-sensitive `schema` and `sequence` names; owner
references use exact `schema`, `table` and `column` names. Same-named sequences
in different schemas remain distinct.

## Ownership model and diagnostics

Each sequence carries an explicit `ownership` union:

- `{ state: 'owned', owner: ColumnIdentity }` — bound to a normalized owning column
- `{ state: 'unowned' }` — explicitly detached from any owning column
- `{ state: 'unknown' }` — ownership could not be determined

For each sequence present in both inventories (retained) that was previously
`owned`:

- `sequence-ownership-lost`: ownership changed to explicit `unowned`.
- `sequence-ownership-transferred`: ownership changed to a different owning
  schema, table or column, even when other sequence parameters are unchanged.
- `sequence-ownership-inconclusive`: ownership became `unknown`, kept distinct
  from explicit removal of ownership.

Sequences that are unchanged, initially `unowned`, initially `unknown`, newly
created, or removed from the inventory produce no ownership diagnostic.

## Scope and bounds

Findings are scoped to lifecycle coupling between retained sequences and their
owning columns. The helper does not predict generated sequence values, execute
migrations, parse SQL, or perform I/O. It is not exported from the package
entrypoint or integrated into runtime or DataGuard execution.

Both inventories must set `complete: true`. Malformed, duplicate, incomplete or
oversized inputs throw rather than emit partial results. Each inventory is
limited to 10,000 entries, identifiers to 256 characters without control
characters, and source references to between 1 and 100 unique relative paths of
at most 512 characters with positive safe-integer line numbers. Diagnostics sort
by exact `(schema, sequence)` identity; source locations sort by `(path, line)`.
Inputs are not mutated.

## Provenance and limits

Provenance reports `validatorVersion: '1.0.0'` and
`maxEvidenceLevel: 'static_tool'`. This does not prove that an external tool,
sandbox, CI pipeline, or database test ran. Callers establish inventory
completeness, identifier normalization, ownership accuracy and source relevance.
No live migration, sandbox execution, policy change or database integration is
included.
