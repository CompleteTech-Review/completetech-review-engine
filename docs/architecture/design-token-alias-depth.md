# Offline design token alias depth

`compareDesignTokenAliasDepth` is an internal `@ctr/evidence` helper. It
compares caller-normalized token inventories across two revisions and reports
retained usages whose resolved alias chain newly exceeds an explicitly supplied
platform `maxDepth` limit.

The helper supplies no default design limit. Callers must pass `maxDepth` as a
non-negative safe integer; `0` allows concrete tokens only and rejects any alias
edge.

Themes are identified by exact, case-sensitive names. Token keys and aliases
follow the same exact-key, same-theme convention as
`compareDesignTokenAliasRetargeting`. A token without an `alias` is terminal and
has depth `0`. Each alias edge adds `1` to the depth. Theme names and token keys
must be unique within their revision. Usages are identified by
`(theme, file, line, key)`; duplicate coordinates are deduplicated.

For each retained usage, both revisions are resolved independently per theme
using iterative bounded traversal with per-theme memoized shared suffix reuse.
Each cycle node records itself as the repeated reference, and stem nodes leading
into a cycle record the cycle entry key, so resolution does not depend on
traversal order.

Only new breaches produce `alias-depth-exceeded`: `beforeDepth <= maxDepth` and
`afterDepth > maxDepth`. Chains equal to `maxDepth`, shorter repaired chains,
and chains that already exceeded `maxDepth` in `before` produce no diagnostic.
Retargets that reach the same terminal token through extra hops beyond
`maxDepth` are reported with both depths and both terminal keys. Every affected
retained consumer receives its own diagnostic even when its own reference did
not change.

If resolution fails on either side, `unresolved-chain` identifies that side and
distinguishes an unknown theme, incomplete theme, missing reference, or alias
cycle. Incomplete or unresolved comparisons are never reported as proven new
depth breaches.

Diagnostics are sorted by serialized usage coordinate, so input ordering does
not affect output. The helper performs no I/O, tool execution, shared export, or
CI action.

## Input limits

- `maxDepth` must be explicitly provided as a safe integer `>= 0`.
- At most 500 themes and 20,000 tokens per revision.
- At most 5,000 usages.
- Labels and keys are non-empty strings up to 1,024 characters.
- At most 1,000,000 combined label characters.
- At most 1,000,000 combined resolution steps across both revisions.
- Duplicate theme or token identities and invalid lines are rejected.

## Limitations

Inventories are caller-normalized snapshots. `complete: true` is an input
assumption, not authenticated proof that a source inventory is complete. This
helper only establishes alias depth changes from the supplied data. It does not
inspect rendered values, prove a user-visible regression, or confirm that a
review or tool ran. Its output is raw static analysis evidence and has a
`static_tool` ceiling only when a trusted runtime authenticates and binds
complete inputs and execution. This helper does not itself assign evidence
levels or provenance.
