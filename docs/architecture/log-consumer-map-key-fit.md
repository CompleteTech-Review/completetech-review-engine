# Structured log consumer map key fit

`compareLogConsumerMapKeyFit` compares caller-normalized producer dynamic object
key domains before and after a change with explicit consumer allowlists of
permitted keys. Requirements match by event name and complete path segment
array, keeping consumer ID, schema version, event identity and segmented field
paths separate. Dotted literal segments such as `['meta', 'http.route']` remain
distinct from nested paths such as `['meta', 'http', 'route']`.

Each producer map field declares its key domain as:

- `{ kind: 'finite', keys }` for an explicit finite set of declared key names,
  where order does not affect equality;
- `{ kind: 'unrestricted' }` for an explicitly open key domain; or
- `null` for an unknown or missing observation.

`null` is strictly distinct from `unrestricted`. A requirement with `keys: null`
or a missing field in a complete event emits `missing-observation` and marks the
overall result `inconclusive`. An event marked `complete: false`, or an absent
event in an incomplete inventory, emits `incomplete-event` and also marks the
result `inconclusive`. Complete event pairs remain comparable when other events
are incomplete.

For complete comparable pairs:

- Each declared key in the `after` finite set that is outside the consumer
  allowlist emits `unexpected-key` with that declared key name. It is marked
  `newly-incompatible` when not previously permitted, or `existing-mismatch`
  when already present in `before` (or when `before` was `unrestricted`).
- An `after` domain of `unrestricted` emits `unrestricted-domain`. It is marked
  `newly-incompatible` when `before` was a compatible finite set, or
  `existing-mismatch` when `before` was already incompatible (either
  `unrestricted` or containing a disallowed key).
- Key removal and narrowing to a compatible finite set emit no diagnostics.

Inputs are bounded to 1,000 events, 10,000 producer fields, 1,000 consumers,
10,000 requirements, 1,000 keys per domain or allowlist, eight path segments and
20,000 diagnostics. All identifiers and key names must match the literal
identifier pattern (no wildcards or regexes). Duplicate event names, field paths
within an event, keys within a domain or allowlist, consumer IDs or consumer
requirements are rejected with `invalid input`. Results are deterministically
sorted by event, path, consumer ID, schema version, diagnostic code and key.

This is deterministic static metadata comparison only. It does not ingest logs,
emit sample log values, evaluate arbitrary patterns, infer key sets or change
schemas. Its evidence ceiling is `static_tool`; it does not claim runtime or
live validation.
