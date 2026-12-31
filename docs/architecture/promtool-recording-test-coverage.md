# Promtool recording rule test coverage

`comparePromtoolRecordingTestCoverage` projects caller-normalized test observations
onto changed recording rules. A rule is identified by its repository-relative file,
group and recorded series, so a repeated series name in another file or group and
label-specific sibling series remain distinct. A test counts only when its
normalized case contains an explicitly resolved reference matching all three
identity fields. PromQL substrings and a successful promtool command do not
establish per-rule coverage.

Resolved cases distinguish passed sample assertions, passed explicit empty
expectations and failures. Ambiguous cases list their possible rule references
and are surfaced on each matching rule; unresolved cases remain in the supplied
inventory without being attributed. Rules with no attributable evidence are
`missing`. Stale revisions or missing rule-file observations make affected
results unavailable. `inventoryComplete` remains visible, and an incomplete
inventory keeps the overall result incomplete even when supplied cases map
successfully. Duplicate case IDs and duplicate changed-rule identities are
rejected.

The helper is bounded to 10,000 rules, 5,000 rule files and 20,000 cases. It does
not parse rule or test files, execute promtool, verify caller provenance, or
establish that the normalized case inventory is authentic or complete. Results
have an evidence ceiling of `static_tool`; callers remain responsible for
binding the source observations and inventories to the same immutable revision.
