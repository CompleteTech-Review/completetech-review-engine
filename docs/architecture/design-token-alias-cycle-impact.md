# Offline design token alias cycle impact

`compareDesignTokenAliasCycleImpact` is an internal `@ctr/evidence` helper that
identifies caller-supplied design token usages which resolved cleanly in the
`before` revision and become blocked specifically because their alias chain
reaches a cycle in the `after` revision. It reuses the exact-key, same-theme
snapshot conventions of `compareTokenAliasCycles` and
`compareDesignTokenAliasRetargeting`.

## Semantics

Each theme is evaluated as an isolated, exact, case-sensitive graph where each
token has at most one `alias` pointing to a key in the same theme. A token
without an `alias` is terminal. A usage is identified by
`(theme, file, line, key)`; duplicate usage coordinates are deduplicated.

A usage is reported as newly cyclic only when all of the following hold:

- The usage's theme exists and is marked `complete: true` in both revisions.
- The usage's alias chain resolves to a terminal token in `before`.
- The usage's alias chain reaches a cycle in `after`.

Missing themes, incomplete snapshots, missing token references in either
revision, already cyclic paths in `before`, repaired chains, and renamed
terminals that still resolve are excluded from `newly-cyclic-usage` diagnostics.

Affected usages that reach the same cycle `(theme, sorted cycleMemberKeys)` are
grouped into a single diagnostic so the cycle witness is included once per
affected dependency chain. `cycleMemberKeys` lists the sorted keys forming the
cycle itself, `upstreamAliases` lists the disjoint sorted keys outside the cycle
traversed along the affected usages' chains, and `usages` retains the sorted
`{ file, line, key }` locations. Output order is deterministic and independent
of input theme, token, and usage ordering.

## Input assumptions and bounds

- At most 500 themes and 20,000 tokens per revision.
- At most 5,000 usages.
- Labels and keys are non-empty strings up to 1,024 characters.
- At most 1,000,000 combined label characters.
- At most 1,000,000 combined iterative resolution steps across both revisions.
- Output is capped at 5,000 diagnostics, 5,000 retained usages, and 20,000
  combined emitted cycle-member and upstream-alias keys.
- Duplicate themes or token keys, invalid lines, malformed labels, and oversized
  inputs throw without returning partial results.

Inventories are caller-normalized snapshots. `complete: true` is an input
assumption, not authenticated proof that a source inventory is complete. The
helper performs no I/O, mutates no caller inputs, parses no source files, and is
not exported from `@ctr/evidence`. Its output is raw static graph evidence only:
it makes no visual, CSS-runtime, or rendering claims and does not assign
evidence levels or provenance. A trusted runtime must authenticate and bind both
revisions, verify completeness, and run the pinned helper offline or in a
sandbox before mapping independent evidence to at most `static_tool`.
