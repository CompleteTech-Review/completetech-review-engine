# Prometheus recording rule label loss comparison

`compareRecordingRuleLabelLoss` compares explicit `labels` maps on retained
Prometheus recording rules across two complete, caller-normalized rule
inventories. This module is internal to `@ctr/evidence` and is not exported from
the package entrypoint.

## Supported subset

- Matches recording rules by full logical identity: `(ruleset, group, name)`
  with `kind: 'recording'`.
- Keeps alert rules (`kind: 'alert'`) separate even when they share the same
  `ruleset`, `group`, and `name`. Alert labels are not inspected or reported.
- Keeps recording rules with the same `name` in different `group` or `ruleset`
  values distinct.
- Compares only explicitly declared label maps on recording rules present in
  both `base` and `head`. Reordered label keys and moved file/line locations
  with unchanged label key/value pairs produce no diagnostics.
- Reports `changeKind: 'removed'` when a declared key exists in `base` and is
  absent in `head`, and `changeKind: 'changed'` when a declared key exists in
  both inventories with different string values.
- Returns `static_tool` diagnostics with `ruleset`, `group`, `record`, `key`,
  `changeKind`, `baseLocation`, and `headLocation` while omitting raw label
  values.
- Sorts diagnostics deterministically regardless of input rule or label key
  order.
- Bounds inventories to at most 10,000 rules, 256 explicit labels per recording
  rule, 512-character safe identifiers, 1,024-character relative file paths,
  positive safe integer line numbers, 256-character label keys matching
  `^[A-Za-z_][A-Za-z0-9_]{0,255}$`, and 2,048-character string label values.
- Rejects duplicate declarations at the same `(ruleset, group, kind, name, file,
line)` location and rejects duplicate recording rule identities
  `(ruleset, group, name)` within either inventory.
- Returns `status: 'incomplete'` with `unavailable` naming `'base'` and/or
  `'head'` and an empty diagnostic list when either inventory is `omitted` or
  `parse_failed`.

## Limitations

- The evidence ceiling is `static_tool`. It consumes caller-normalized data and
  does not execute `promtool`, parse YAML rule files, or prove that inventories
  are complete or authentic.
- It compares only explicit `labels` maps declared on recording rules. It makes
  no assumptions about labels inherited from, dropped by, or renamed within
  PromQL expressions.
- It does not compare alert rule labels, rule additions, or removed recording
  rules.
- It does not track expression dependencies or verify runtime metric
  cardinality, evaluation, or alert delivery.
