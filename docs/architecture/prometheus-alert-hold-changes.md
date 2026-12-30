# Prometheus alert hold duration changes

`comparePrometheusAlertHoldChanges` compares caller-normalized effective hold
durations (`for` values normalized to milliseconds) for Prometheus alert rules
between two complete inventories. This module is internal and offline: it is not
re-exported from `@ctr/evidence` and performs no tool execution, file I/O, or
network access.

## Matching and change classification

An alert rule is identified by `(ruleset, file, group, name)`. Including the
relative file path and group prevents accidental cross-group or cross-file
matches when multiple rules share the same alert name, and ensures that an alert
moving to a different group is not falsely paired across groups.

For each alert identity present in both complete inventories:

- Both durations must be explicitly supplied via `holdDurationMs` as either a
  non-negative safe integer (milliseconds) or `null` (unknown). Missing,
  negative, fractional, non-finite, or string durations are rejected.
- `null` is kept distinct from `0`. Pairs where either or both sides are `null`
  are reported in `unknown` with `reason: 'base-unknown'`, `'head-unknown'`, or
  `'both-unknown'` and the exact before/after values.
- Known pairs with equal normalized values (for example `1m` and `60s` both
  normalized to `60000`) produce no entry.
- Known pairs that differ are reported in `changes` with exact `beforeMs` and
  `afterMs` values and `kind`:
  - `'introduced'` when `beforeMs === 0` and `afterMs > 0`;
  - `'increased'` when `beforeMs > 0` and `afterMs > beforeMs`;
  - `'decreased'` when `beforeMs > 0` and `afterMs < beforeMs` (including down
    to `0`).

Results are sorted deterministically by `(ruleset, file, group, alert)` and
carry `validatorVersion` and `evidenceCeiling: 'static_tool'`.

## Input assumptions and bounds

- Each inventory may contain at most 10,000 rules in a dense array.
- `ruleset`, `group`, and `name` are safe identifiers of at most 512 characters.
- `file` is a relative POSIX-style path of at most 1,024 characters without
  leading slashes, drive letters, backslashes, or `.`/`..` segments.
- `line` is a positive safe integer.
- Duplicate `(ruleset, file, group, name)` identities within a single
  inventory are rejected with `invalid normalized input`.
- If either inventory has status `'omitted'`, `'partial'`, or `'parse_failed'`,
  the helper returns `status: 'incomplete'`, lists which side(s) are unavailable
  in `unavailable`, and emits empty `changes` and `unknown` arrays.

## Out of scope and limits

- The caller is responsible for parsing Prometheus rule files, resolving unit
  strings (such as `1m` vs `60s`) into exact integer milliseconds, and
  establishing inventory completeness and provenance.
- Lost rules, newly added rules, labels, annotations, PromQL expression
  evaluation, and notification delivery are outside this comparison.
- The evidence ceiling is `static_tool`. Output describes static rule-duration
  changes only and does not imply that alerts fired, that promtool ran in CI, or
  that monitoring drills were performed.
