# Prometheus recording rule cycles

`comparePrometheusRecordingCycleDelta` compares the dependencies of recording
rules in two caller-normalized revisions. It reports structural feedback. For
example, if a group records `job:errors` from `job:requests` and a second group
starts reading `job:errors` to record `job:requests`, the two outputs now form
one cycle.

## Inputs

Each of `base` and `head` supplies `status: 'complete'` and a `rules` array.
Every rule must supply `relations` with `status: 'complete'` and a `reads`
array, including an empty array for a known leaf. A snapshot or relation
inventory marked `omitted`, `parse_failed` or `incomplete` makes the comparison
`incomplete`. The result names the unavailable sides and contains no cycles or
read diagnostics. A missing array on a complete inventory is invalid.

The producer identity is the case-sensitive tuple `(ruleset, group, ruleId)`.
The caller assigns stable IDs independent of file and evaluation order. The
output identity also includes the recorded `metric`. A file move or reorder
preserves identity. Renaming a group, rule ID or output changes identity.
Each read names a metric and one of three kinds.

- `recording` requires an explicit `producer` with all three identity fields.
  The producer must exist in the reader's ruleset in that revision and record
  the named metric. Groups and files may differ.
- `raw` ends the dependency chain. The caller has established that this read
  consumes a raw metric.
- `unresolved` means the read was inventoried but its producer is unknown.
  Neither raw nor unresolved reads accept a producer.

Only a recording read with a single producer of that metric in scope confirms
an edge from reader to producer. Multiple producers make the read ambiguous
even if the caller picked one. The helper lists these reads separately in
`unassessed` by snapshot, reader and metric, with reason `multiple-producers`
or `unresolved`. Such results are `partial`. Other complete comparisons are
`compared`. Repeated edges and repeated diagnostics collapse.

## Interpretation

The helper uses the [import cycle comparator](import-cycle-delta.md) on stable,
sorted output identities. Each cyclic strongly connected component in the
confirmed head graph appears once. Its sorted `members` exclude downstream
readers. Its `witness` follows a closed path of confirmed head reads with the
first output repeated at the end. Each step includes the file, group, stable
rule ID, zero-based group and rule indexes and one-based line. Input order
cannot change the path. A witness may visit only part of a component.

- `existing` means all members were mutually reachable in one base component.
  An extra internal edge or a split that preserves mutual reachability does
  not introduce a new set. A singleton needs a direct self-read in both
  revisions to be existing.
- `new` includes a newly self-referencing singleton and a cycle that expands
  or merges prior components. Removed cycles are omitted.
- `uncertain` means a confirmed head cycle could have existed in base.
  A separate conservative check allows every candidate for unassessed base
  reads of the same metric in the same ruleset. This can withhold a new
  classification even if some candidates are mutually exclusive. Candidate
  edges never appear in witnesses or establish an existing cycle.

## Bounds and evidence

Each snapshot allows 1,000 rules and 10,000 reads including repeats. The base
uncertainty check also caps the sum of distinct confirmed edges and candidate
entries at 10,000. Identifiers use up to 512 ASCII letters, digits or
`_:@./-` with no leading dot, slash or hyphen and no empty, dot or parent
path segments. Metric names use the classic Prometheus pattern
`[A-Za-z_:][A-Za-z0-9_:]*` up to 512 characters. Files must be normalized
repository-relative paths up to 1,024 characters. Coordinates must be safe
integers. Duplicate producer identities, invalid references, malformed data
and excess input throw `invalid normalized input`.

This internal offline helper has a `static_tool` evidence ceiling. Callers
must verify snapshot provenance, completeness and read resolution. It does
not parse YAML or PromQL, run promtool, evaluate labels or samples, or
establish tool acceptance, runtime behavior or alert delivery. Sandbox
integration, the package entrypoint and UI are unchanged.
