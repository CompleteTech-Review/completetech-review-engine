# Prometheus alert collision comparison

`comparePrometheusAlertCollisions` compares two complete, caller-normalized
Prometheus rule inventories to detect new static collisions between alert
declarations. Each alert declaration is keyed by its independently identified
rule `source` (for example an environment or cluster), declared alert `name`,
and canonicalized static `labels` set (keys sorted lexicographically). Labels
in different key orders produce the same key. Distinct `source` values remain
separate so the same alert name and labels in different environments do not
collide.

A collision group is reported when a `(source, alert, labels)` key appears at
least twice in the `head` inventory and at least one head declaration has no
identical declaration in `base` (same source, group, file, line, alert name, and
labels). An unchanged existing collision between `base` and `head` is not
reported, while a new declaration joining an existing collision is reported
even if another declaration leaves that group in the same change. Removing a
distinguishing static label so previously distinct declarations share a key is
reported as a new collision group with all locations retained in deterministic
order. Recording rules are validated and checked for duplicate input identity,
but excluded from alert collision groups.

## Supported inputs and bounds

- Both `base` and `head` inventories accept `complete`, `omitted`,
  `parse_failed`, or `incomplete`.
- A `complete` inventory holds at most 10,000 declarations.
- `source`, `group`, and `name` are safe identifiers of at most 512
  characters with no empty, `.`, or `..` path segments.
- `file` is a relative path of at most 1,024 characters; `line` is a positive
  safe integer.
- `labels` is a plain string-to-string record with at most 64 entries. Label
  keys must match `/^[a-zA-Z_][a-zA-Z0-9_]*$/` (at most 128 characters). Label
  values are at most 512 characters and contain no ASCII control characters.
- Duplicate input identities `(source, group, kind, name, file, line)` within
  an inventory are rejected.
- Output returns deterministic grouped results instead of enumerating pairs:
  at most 1,000 collision groups (`truncated` marks overflow) and at most 100
  sorted locations per group (`locationsTruncated` marks overflow).

## Uncertainty and limits

- If either inventory is `omitted`, `parse_failed`, or `incomplete`, the result
  is `status: 'uncertain'` with `reason: 'incomplete_inventory'` and no
  collision groups.
- If any alert declaration contains Go template delimiters (`{{` or `}}`) in a
  static label value, the result is `status: 'uncertain'` with
  `reason: 'dynamic_labels'`, up to 100 sorted dynamic declarations
  (`dynamicTruncated` marks overflow), and no collision groups.
- The evidence ceiling is `static_tool`. This helper is internal to
  `@ctr/evidence`; it does not execute `promtool`, parse YAML rule files, or
  prove inventory completeness or provenance.
- Static label equality does not establish anything about actual runtime time
  series, PromQL expression output labels, alert firing, or Alertmanager
  grouping and deduplication.
