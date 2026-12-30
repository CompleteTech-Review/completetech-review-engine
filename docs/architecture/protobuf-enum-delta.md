# Offline protobuf enum delta

`diffProtobufEnums` compares caller-normalized protobuf enum inventories from two
revisions alongside `diffProtobufFields`. It matches retained enums by exact
fully qualified name (without a leading dot, preserving packages and nesting
such as `acme.v1.Order.Status`) and tracks values by `(fullName, valueName)` so
different packages sharing a short enum name never collide and multiple
legitimate aliases sharing the same integer value are preserved without being
collapsed into a single entry.

On retained enums:

- A symbolic name present in `before` and absent in `after` is reported as
  `removed-enum-value` when the `after` inventory and enum are complete.
- A symbolic name present on both sides with a different integer `number` is
  reported as `changed-enum-value-number`, even when the inventory or enum is
  incomplete.
- A symbolic name that newly acquires an integer `number` previously assigned to
  another name that has vacated that number (either reassigned to a different
  number on both sides, or removed when `after` is complete) is reported as
  `reused-enum-number`. Adding a new alias to a number still held by its
  original name is not reported as reuse.
- A symbolic name added in `after` is recorded under `additions` when the
  `before` inventory and enum are complete.

Unknown or incomplete inventories are represented explicitly via
`status: 'unknown' | 'incomplete'` (or per-enum `incomplete: true`). The result
sets top-level `status: 'inconclusive'`, emits `inventory-unknown`,
`inventory-incomplete`, or `incomplete-enum` diagnostics, and suppresses
removals, additions, or reuse claims that depend on the missing side.

Each revision permits at most 1,000 unique enums and 10,000 total enum values.
At most 10,000 `reused-enum-number` pair diagnostics are emitted per comparison.
If another pair would exceed that limit, the result includes
`reuse-diagnostics-truncated` for each enum whose reuse pairs were omitted and
has `status: 'inconclusive'`. The limit suppresses only excess reuse-pair
diagnostics; comparisons and other diagnostics for every enum still run. The
marker identifies affected enums but does not list each omitted pair.
Signed 32-bit integer values (`-2147483648..2147483647`) are supported and `-0`
is normalized to `0`. Duplicate enum names, duplicate symbolic value names
within an enum, sparse arrays, non-integer or out-of-range numbers, malformed
names, and invalid source references (including `..` path segments) are rejected
with a generic `invalid normalized input` error that does not echo input values.
Output ordering is deterministic (inventory diagnostics by `side`, then per-enum
diagnostics by `fullName`, code rank, and value fields; additions by `fullName`
and `valueName`). Extra input properties are ignored, inputs are not mutated,
and optional supplied `source` references (`{ file, line }`) are copied onto
observations.

All observations carry `evidenceLevel: 'static_tool'` as an offline ceiling, not
proof that `buf` or any runtime check executed. This module does not execute
`buf`, compare RPCs or message fields, parse `.proto` files, or assign release
versions. It remains internal and offline; package exports, manifests, CI
ingestion, and UI are unchanged. Owners must supply authenticated extraction,
pinned sandbox execution, and release policy decisions.
