# Migration sequence residue overlap comparison

`compareMigrationSequenceResidueOverlaps` compares pairs of caller-normalized,
ascending, noncycling integer sequences explicitly assigned to the same
`keySpace`. It remains internal to `@ctr/evidence`.

## Supported subset

A pair is analyzed when both sequences in the pair satisfy all of the following:

- Assigned to the same explicit `keySpace` string (unassigned sequences and
  pairs in separate key spaces are ignored).
- `cycle: 'no-cycle'` (cycling sequences and missing/unknown cycle modes are
  marked inconclusive).
- Known positive integer `increment` (`kind: 'integer'`, value `> 0`).
- Explicit finite `start`, `minValue`, and `maxValue` as canonical signed
  decimal integer strings (matching the integer text convention of
  `migration-sequence-step`: `/^-?(?:0|[1-9][0-9]*)$/`, up to 256 characters),
  with `minValue <= start <= maxValue`.

All arithmetic uses exact `BigInt` values and an iterative extended Euclidean
algorithm. The first shared reachable value
`x = start_a + k_a * inc_a = start_b + k_b * inc_b` (`k_a, k_b >= 0`,
`x <= min(max_a, max_b)`) is computed directly in closed form without
enumerating generated values.

## Reporting rules

- When two sequences share no reachable value in `before` (or were not both in
  the same `keySpace` before) and share at least one reachable value in `after`,
  the helper emits `sequence-residue-overlap-introduced` with
  `assessment: 'possible-overlap-only'`, the exact `firstSharedValue`, and
  `rangeAlreadyOverlapped` indicating whether their `before` ranges overlapped
  even while their reachable residue classes were disjoint.
- Pre-existing reachable overlap in the same `keySpace` is not reported as
  newly introduced.
- A common residue value that falls strictly above `min(max_a, max_b)` is not
  reported as an overlap.
- Renames are caller-provided, one-to-one, and never inferred.

## Bounds and explicit uncertainty

- Inventories and rename lists are limited to 10,000 entries.
- Pair comparisons are bounded at `MAX_PAIRS = 10,000` across key spaces; when
  exceeded, an `inconclusive` entry with `reason: 'pair-limit-exceeded'` is
  emitted and evaluation stops.
- Incomplete inventories produce `inconclusive` with
  `reason: 'incomplete-inventory'`.
- Unsupported or unknown inputs on a pair produce `inconclusive` with one of:
  `unsupported-cycle-mode`, `unknown-cycle-mode`, `unknown-increment`,
  `unsupported-direction`, `incomplete-bounds`, or
  `unsupported-start-outside-bounds`.
- Malformed integer text, zero increments, inverted bounds (`minValue > maxValue`),
  duplicate identities, invalid key spaces, conflicting renames, sparse arrays,
  and invalid source references throw.
- Identifiers and integer strings are limited to 256 characters; source
  references are limited to 100 unique `{ path, line }` pairs with positive
  safe-integer lines and relative paths of at most 512 characters.

Diagnostics and inconclusive entries are deterministic and sorted by
`keySpace` and canonical `(schema, name)` identity; sources sort by
`(path, line)`. Inputs are not mutated, and the helper performs no I/O.

## Scope and limits

Provenance sets `validatorVersion: '1.0.0'` and
`maxEvidenceLevel: 'static_tool'`, without establishing that a tool ran. The
helper reports possible reachable-value overlap only: it does not parse or
execute SQL, query a database, inspect live sequence state, predict ID
collisions, or claim migration safety. It is not integrated with package
exports, manifests, runtime, or CI.
