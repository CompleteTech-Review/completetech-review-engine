# Retry deadline cleanup reserve

`@ctr/evidence` includes an internal helper, `assessRetryDeadlineCleanupReserves`,
that compares caller-normalized retry schedules against an explicitly declared
post-attempt cleanup allowance inside the same overall deadline. It reuses
`assessRetryTimeEnvelopes` for worst-case retry arithmetic and does not infer a
cleanup reserve, modify retry policy, or run timers.

## Semantics

Each policy supplies the fields accepted by `assessRetryTimeEnvelopes`, an
explicit non-negative safe-integer `cleanupReserveMs` (representing mandatory
cleanup run once after the final attempt), and an optional `cleanupSource`
reference binding that allowance to a source location.

- `fits-with-reserve`: the raw retry schedule fits the deadline and
  `worstCaseMs + cleanupReserveMs <= deadlineMs` (exact equality fits with
  `shortfallMs: 0`).
- `reserve-shortfall`: the raw retry schedule fits the deadline
  (`worstCaseMs <= deadlineMs`), but leaves less remaining headroom than
  `cleanupReserveMs`. Reports `headroomMs`, `cleanupReserveMs`,
  `totalWithReserveMs`, and `shortfallMs`.
- `exceeds-deadline`: the raw retry schedule already exceeds the deadline before
  cleanup (`headroomMs: 0`). Kept distinct from `reserve-shortfall` and reports
  both raw `excessMs` and total `shortfallMs` including the cleanup reserve.
- `unknown`: missing or invalid retry evidence, inconsistent attempt/delay
  counts, missing or invalid `cleanupReserveMs` (`missing-cleanup-reserve`), or
  unsafe integer arithmetic in either the retry envelope or
  `worstCaseMs + cleanupReserveMs` (`unsafe-arithmetic`). Unknown checks are
  never treated as safe.

All checks include copied `source` (and `cleanupSource` when provided)
references and are tagged `evidenceLevel: 'static_tool'`.

## Input bounds

- `policies` must be an array with at most `1000` entries; each entry must be a
  plain non-null, non-array object.
- `retryDelayBoundsMs` inherits the `1000`-entry limit from
  `assessRetryTimeEnvelopes`.
- Identifiers match `/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`. Source paths are
  relative, at most `512` characters, and reject parent traversal (`..`). Lines
  must be positive safe integers.
- Durations (`perAttemptMs`, `deadlineMs`, each retry delay `max`, and
  `cleanupReserveMs`) must be non-negative safe integers in milliseconds.
- `cleanupReserveMs: 0` is accepted only when explicitly supplied; omission
  produces `unknown` with reason `missing-cleanup-reserve`.

## Evidence limitations

Outputs are versioned `static_tool` evidence derived solely from the
caller-normalized inputs. They do not verify repository provenance, measure
runtime attempt or cleanup durations, execute drills or timers, or prove that
cleanup completes within its declared allowance. The caller remains responsible
for binding policy values, cleanup allowances, and source references to the
reviewed snapshot.
