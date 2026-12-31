# Migration sequence step comparison

`compareMigrationSequenceSteps` compares caller-normalized before and after
sequence inventories and remains internal to `@ctr/evidence`. It matches exact,
case-sensitive qualified `(schema, name)` sequence identities.

Each sequence carries an effective `increment` that is either a non-zero
signed decimal integer string (`kind: 'integer'`) or `kind: 'unknown'`.
Optional `start`, `minValue` and `maxValue` fields are validated as canonical
decimal integer strings when supplied, and changes limited to start or bounds
produce no diagnostic when the effective increment is unchanged. Increment values
are parsed with `BigInt` and serialized as exact decimal strings so values
outside JavaScript's safe integer range are never rounded.

For retained sequences with known effective increments, the helper separates
direction changes from stride magnitude changes:

- `sequence-increment-sign-reversal` is emitted when the direction flips between
  `ascending` and `descending`.
- `sequence-increment-magnitude-change` is emitted when the absolute stride
  changes.
- When both direction and magnitude change, both diagnostics are emitted in
  deterministic order (sign reversal before magnitude change).

Renames are caller-provided and never inferred. They must be one-to-one,
reference existing before and after sequences, and must not collide with an
unrenamed sequence retained under the same target identity. Duplicate
identities, zero or malformed increment strings, malformed metadata, conflicting
renames and oversized inputs throw. An incomplete inventory makes the comparison
inconclusive; an unknown increment on a retained sequence produces a
sequence-level inconclusive result (`unknown-increment`).

Both inventories and rename lists are limited to 10,000 entries; identifiers and
integer strings are limited to 256 characters; source references are limited to
100 unique path and line pairs, with positive safe-integer lines and relative
paths of at most 512 characters. Diagnostics sort by original identity key, and
source references sort by path and line. Inputs are not mutated, and the helper
performs no I/O.

The caller is responsible for inventory completeness, normalization, rename
accuracy and source relevance. Provenance sets a maximum evidence level of
`static_tool`, without establishing that a tool ran. The helper describes
configuration drift only: it does not parse or execute SQL, query a database,
inspect stored sequence state, predict ID collisions, or claim migration safety.
It is not integrated with shared exports, manifests, runtime or CI.
