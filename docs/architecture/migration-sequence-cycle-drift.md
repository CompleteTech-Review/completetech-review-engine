# Migration sequence cycle drift

`analyzeMigrationSequenceCycleDrift` compares caller-normalized, complete before
and after database sequence inventories and remains internal to `@ctr/evidence`.
It identifies retained sequences that switch between cycling (`cycle`) and
stopping at their boundary (`no-cycle`).

## Identity and rename handling

- Identities are exact, case-sensitive `(schema, sequence)` tuples, so
  same-named sequences in different schemas remain distinct.
- Renames are caller-supplied and never inferred. Explicit renames must be
  one-to-one, point to existing entries in `before` and `after`, and must not
  collide with an unrenamed retained sequence. Cross-schema moves are accepted
  when explicitly listed in `renames`.
- Removed and newly added sequences do not produce cycle-drift diagnostics.

## Reporting rules

- `no-cycle` to `cycle` emits `sequence-cycle-enabled` (value reuse enabled at
  the sequence boundary).
- `cycle` to `no-cycle` emits `sequence-cycle-disabled` (exhaustion introduced
  at the sequence boundary).
- If either side reports `cycle: 'unknown'` on a retained sequence, the helper
  emits an `inconclusive` entry with `reason: 'missing-cycle-metadata'`.
- Unchanged cycle modes produce no diagnostic, even when `increment`,
  `minValue`, or `maxValue` change.
- Known `increment`, `minValue`, and `maxValue` values are retained as exact
  canonical decimal integer strings alongside derived `incrementDirection`
  (`ascending`, `descending`, or `unknown`).

## Validation and bounds

Both snapshots must declare `complete: true`. Incomplete, malformed, sparse,
duplicate, conflicting, or oversized inputs throw rather than producing
misleading output:

- At most 10,000 sequences per snapshot and 10,000 renames. Total output entries
  (`diagnostics` plus `inconclusive`) are naturally bounded by the `before`
  snapshot limit.
- Duplicate `(schema, sequence)` entries in either snapshot throw
  `duplicate sequence definition`.
- Schema and sequence identifiers must be non-blank strings of at most 256
  characters with no ASCII control characters.
- Optional `increment`, `minValue`, and `maxValue` values must be canonical
  decimal integer strings of at most 128 characters. `increment` must be
  non-zero, and `minValue` must not exceed `maxValue`.
- Source references inherit `MigrationSource` conventions: 1 to 100 unique
  `{ path, line }` pairs, relative paths up to 512 characters matching
  `[A-Za-z0-9_./-]+` without empty, `.`, or `..` segments, and positive
  safe-integer line numbers.

Results are deterministic and independent of input order. Diagnostics and
inconclusive entries sort by canonical `(schema, sequence)` identity, and
sources sort by `(path, line)`. Inputs are not mutated.

## Scope and limits

Provenance reports `validatorVersion: '1.0.0'` and
`maxEvidenceLevel: 'static_tool'`. The helper performs no SQL parsing or
execution, database access, or I/O. It does not track or predict the current
sequence value and makes no claim of imminent collisions or exhaustion timing.
It is not wired into package exports, manifests, runtime execution, or CI.
