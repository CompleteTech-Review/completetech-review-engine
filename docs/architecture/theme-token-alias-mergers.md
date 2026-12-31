# Offline theme token alias mergers

`compareThemeTokenAliasMergers` is an internal `@ctr/evidence` helper. It
compares paired caller-normalized design token inventories and detects retained
tokens that resolved to distinct terminal tokens in `before` and now resolve to
the same terminal token in `after` within one theme.

Themes are identified by exact, case-sensitive names. Explicit `alias` edges are
followed only inside the same theme, respecting theme boundaries. A token
without an `alias` is terminal. Tokens with both `alias` and `value` are
rejected as ambiguous. Optional literal `value` fields are never compared:
equal literal values at distinct terminal keys do not count as a merger.

Only themes present and marked `complete: true` in both `before` and `after`
are analyzed. Missing or incomplete themes are reported under `skippedThemes`
without emitting merger diagnostics. Only retained tokens (keys present in both
revisions of the theme) are grouped; newly added or removed tokens do not create
merger groups.

Resolution is iterative and memoized per theme and revision. Retained tokens
whose `before` or `after` chain hits a missing target or an alias cycle are
reported under `unresolved` and excluded from merger grouping.

Resolved retained tokens are grouped by `afterTerminalKey` and partitioned by
`beforeTerminalKey`. Each emitted `alias-targets-merged` diagnostic includes
only groups with at least two distinct previous terminal targets, along with
the theme files, terminal source locations, and per-member `beforeSource` and
`afterSource` locations. Existing shared groups that still share a single
previous terminal target are not reported. Grouping runs without enumerating
member pairs.

All output collections are deterministically ordered by code-unit string
comparison (`theme`, `afterTerminalKey`, `beforeTerminalKey`, `key`), so input
ordering does not affect the result. The helper is not exported from the
package entrypoint and performs no I/O, tool execution, or blocking-policy
action.

## Input and output limits

- At most 500 themes and 20,000 tokens per revision.
- Labels, keys, files, aliases, and optional values are non-empty trimmed
  strings up to 1,024 characters without control characters.
- Source `line` values must be safe integers greater than or equal to 1.
- At most 1,000,000 combined label characters.
- At most 1,000,000 combined resolution steps across both revisions.
- At most 5,000 emitted merger groups, 20,000 emitted partitions, 20,000
  emitted members, and 5,000 unresolved entries.
- Duplicate theme or token identities, invalid lines, and ambiguous tokens are
  rejected.

## Evidence limits

Inventories are caller-normalized snapshots. `complete: true` is an input
assumption, not authenticated proof that a source inventory is complete. This
comparator only identifies alias identity mergers from explicit reference
edges in the supplied data. It does not establish that users see a visual
change, that literal values differ, or that any tool, test, or review ran. Its
output carries `evidenceLevel: 'static_tool'` and
`visualTestingClaimed: false`, which applies as a ceiling only when a trusted
runtime authenticates inputs and execution. It does not change public exports,
tool execution, or blocking policy.
