# Offline import boundary exposure

`compareImportBoundaryExposure` measures which caller-designated entry-point
roots newly reach a caller-supplied forbidden import edge
`(rule, source, target)` between `base` and `head` normalized import
inventories, including when the direct violation already existed in `base`.

It reuses the types, identifier validation, bounds, and error contract of
[`import-boundary-delta`](import-boundary-delta.md):

- Exact case-sensitive safe relative module names (max 512 characters, no empty,
  `.` or `..` segments).
- Exact case-sensitive rule names (max 128 characters, matching
  `[A-Za-z0-9][A-Za-z0-9_.:-]*`).
- Per-snapshot bounds of 1,000 modules, 10,000 import entries, and 10,000
  violation entries (including duplicates), plus at most 1,000 caller-designated
  `roots` (duplicates collapsed).
- Every import target must exist in the same snapshot, and every violation must
  reference a direct edge `source -> target` in that snapshot.
- Malformed, sparse, duplicate-module, dangling, or oversized inputs fail with
  the fixed error `invalid normalized input` without echoing untrusted input.
- Inputs are never mutated, and extra fields are ignored.

## Incomplete resolution

Each snapshot must specify `complete` as a boolean. Both snapshots are always
validated for structure, bounds, identities, and edge/violation consistency. If
either `base` or `head` sets `complete: false`, the helper returns
`complete: false`, lists the incomplete snapshot names in `incompleteSnapshots`
(`['base']`, `['head']`, or `['base', 'head']`), and returns `exposures: []`
rather than reporting partial reachability as complete. When both snapshots are
complete, every designated root must exist in both `base` and `head`.

## Reachability and witnesses

A root reaches a violation `(rule, source, target)` in a snapshot when that
exact `(rule, source, target)` violation exists in the snapshot and `source` is
reachable from `root` in the directed import graph (including `root === source`).
Reaching `target` through an unrelated clean edge does not count as reaching
the restricted edge.

An exposure is reported for `(root, rule, source, target)` when the root reaches
the violation in `head` and did not reach that same `(rule, source, target)`
violation in `base`. If the root already reached the violation in `base`, no
exposure is reported even if one route was removed while another remained.
`violationStatus` is `'persistent'` when `(rule, source, target)` existed in
`base` and `'new'` otherwise.

For each unique violation `source`, reverse breadth-first search computes exact
shortest distances once in `O(V + E)` time, handling cycles naturally. Each
witness is then constructed by stepping to the lexicographically smallest
neighbor at distance `d - 1` until `source` is reached, then appending
`target`. This guarantees one deterministic shortest witness across equal-length
routes without enumerating every path. Output `exposures` are sorted in
code-unit order by `root`, `rule`, `source`, then `target`.

## Scope and evidence ceiling

This internal helper keeps graph analysis separate from tool invocation,
project configuration execution, and boundary policy selection. It never infers
rules from paths or runs an external analyzer. Results carry only a validator
version and a `static_tool` evidence ceiling—not execution provenance or a
claim that a tool ran. Trusted integration code must separately authenticate
inputs, completeness, tool execution, and rule provenance before assigning
evidence. Package exports, sandbox execution, and publication are unchanged.
