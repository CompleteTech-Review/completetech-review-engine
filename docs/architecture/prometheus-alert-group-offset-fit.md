# Prometheus alert group offset fit

`comparePrometheusAlertGroupOffsetFit` compares caller-normalized rule group
`query_offset` values before and after a change against fixed alert test
evaluation instants and explicit sample coverage bounds for direct selectors.
It is an internal offline helper in `@ctr/evidence` and is not exported from the
package entrypoint.

## Supported subset

For each alert rule belonging to a rule group identified by `(file, group)`,
the effective query instant for a test evaluated at `evalMs` is computed with
exact integer arithmetic as:

```
effectiveQueryMs = evalMs - queryOffsetMs
```

A supplied effective query instant is considered covered by the pinned sample
interval `[firstSampleMs, lastSampleMs]` when:

```
firstSampleMs <= effectiveQueryMs <= lastSampleMs
```

Both endpoints are inclusive, so a test whose previous effective query instant
equals `firstSampleMs` is covered before the offset change. When the group's
`currentQueryOffsetMs > previousQueryOffsetMs` and a case moves from covered to
uncovered (including shifting before epoch zero), the helper records the case
under both the owning alert entry (`alerts[].newlyUncoveredCases`) and the flat
attributed list (`newlyUncovered`).

Tests whose observation time was corrected to stay within the sample interval,
tests that were already uncovered before the change, and groups whose query
offset did not increase are not flagged as newly uncovered.

## Inconclusive diagnostics and bounds

Missing or non-direct inputs produce deterministic `inconclusive` diagnostics
with sorted reason codes instead of guessing:

- `missing_group`: the rule's `(file, group)` has no entry in `groups`.
- `missing_query_offset`: the group omits `previousQueryOffsetMs` or
  `currentQueryOffsetMs`.
- `ambiguous_case_identity`: a case omits `file` or `group` and matches more
  than one rule with the same alert name.
- `missing_case_identity`: a case omits `file` or `group` even though only one
  rule shares the alert name.
- `unsupported_selector`: `selectorKind` is omitted or `'unsupported'`.
- `missing_timing`: `evalMs`, `firstSampleMs`, or `lastSampleMs` is omitted.

Results are sorted deterministically regardless of input ordering. Validation
rejects malformed inputs, absolute or escaping paths, negative or non-integer
timestamps, inverted sample intervals (`firstSampleMs > lastSampleMs`),
duplicate group, rule or case identities, and collections exceeding 10,000
groups, 10,000 rules or 20,000 cases.

## Out of scope and evidence ceiling

This helper does not parse Prometheus rule files, invoke `promtool`, execute
sandboxes, evaluate PromQL expressions, or model lookback delta behavior. It
only compares supplied exact sample instants for direct selectors. No policy
changes or live integrations are performed. The evidence ceiling is
`static_tool`; callers remain responsible for binding normalized groups, rules
and cases to the same revision.
