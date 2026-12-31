# Prometheus vector matching label check

`checkPrometheusVectorMatchLabels` inspects explicit `on(...)` vector matching
labels on retained Prometheus rules across two caller-normalized expression
observation inventories (`base` and `head`). This module is internal to
`@ctr/evidence` and is not exported from the package entrypoint.

## Supported subset

- Matches retained rules by full logical identity: `(ruleset, group, kind, name)`
  where `kind` is `'alert'` or `'recording'`. Added and removed rules are
  ignored.
- Requires explicit `on(...)` matching semantics (`modifier.kind === 'on'`) and
  comparable operands (`comparable: true`) with complete output label sets
  (`labelSet.status === 'complete'`).
- Reports a `static_tool` diagnostic when a retained rule now matches on a label
  known to be absent from the `left` or `right` operand's complete output label
  set in `head`, including newly added match clauses on a retained rule, newly
  added labels in `on(...)`, and labels dropped from an operand that the rule
  still explicitly matches on.
- Each diagnostic identifies the rule (`ruleset`, `group`, `kind`, `name`),
  `matchId`, `side` (`'left'` or `'right'`), missing `label`, operand `source`,
  and `ruleSource`.
- Does not re-report a missing matching label that was already absent on the
  same operand and match in `base`.
- Separates vector matching mismatches from ordinary output label loss: labels
  dropped from an operand's output label set without being referenced in
  `on(...)` produce no diagnostic.
- Records non-comparable operands, dynamic labels (on an operand or modifier),
  incomplete operand label sets, implicit matching, `ignoring(...)`, and
  unsupported modifiers as `unassessed` entries with a reason, snapshot
  (`'base'` or `'head'`), optional `side`, and source location. When both valid
  and unassessed evidence are present in the same snapshot pair, valid
  diagnostics are preserved and the result status is `'partial'`.
- Returns `status: 'incomplete'` with `unavailable` naming `'base'` and/or
  `'head'` when either inventory is `omitted` or `parse_failed`.
- Sorts `diagnostics` and `unassessed` deterministically regardless of input
  rule, match, or label ordering.
- Bounds inventories to at most 10,000 rules, 64 matches per rule, 256 labels
  per label set or `on(...)` clause, 512-character safe rule identifiers,
  128-character match identifiers, 1,024-character relative file paths, positive
  safe integer line numbers, and label names matching
  `^[A-Za-z_][A-Za-z0-9_]{0,255}$`.
- Rejects duplicate rule identities, duplicate match identifiers within a rule,
  duplicate labels within a label set or modifier, non-plain objects, and
  malformed paths, identifiers, or line numbers.

## Evidence ceiling and limitations

- The evidence ceiling is `static_tool`. It consumes caller-normalized
  snapshots and does not parse PromQL, execute rules or `promtool`, or infer
  live alert evaluation or delivery outcomes.
- It does not validate inventory completeness or authenticity.
- It does not assess `ignoring(...)`, implicit vector matching, dynamic labels,
  non-comparable operands, or unsupported matching modifiers such as
  `group_left`/`group_right`.
- It does not replace ordinary output label loss checks or runtime cardinality
  and alert verification.
