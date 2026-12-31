# Helm Job failure policy exit codes

`inspectHelmJobPolicyExitCodes` is an internal, offline check in `@ctr/evidence`.
It accepts a [normalized Helm render inventory](helm-render-inventory.md).
The caller supplies each document's decoded `spec.podFailurePolicy` as
`podFailurePolicy` alongside its resource identity. Only `batch/v1` Jobs with
a policy are reviewed. An incomplete or failed render returns
`inconclusive` with a single `render-unavailable` diagnostic and no assessments
or findings.

## Ordered coverage

The check walks each Job's rules in declaration order. It compares only
`onExitCodes` predicates with operator `In`, the same explicit DNS label
in `containerName`, and a nonempty set of nonzero signed 32-bit integers in
`values`. Actions `Ignore`, `Count`, `FailJob` and `FailIndex` all participate.
Each code counts once per rule. Its first supported match in that Job and
container supplies the zero-based position in `coveringRuleIndexes`.

For example, suppose rules 0 and 1 for `worker` list `[7]` and `[7, 42]`.
Rule 1 partially overlaps rule 0 and adds coverage for 42. A later rule
listing `[42, 7, 7]` is shadowed by rules 0 and 1 together. Only fully
shadowed rules appear in `findings`. The `ruleAssessments` list also records
`partial-overlap` and `no-overlap` with the covered and uncovered codes.
Uncovered codes indicate gaps in the supported comparisons. They do not
establish that the rule will run.

Condition-based or mixed predicates, other operators, unknown actions,
missing or invalid container names and malformed rules produce diagnostics.
They neither contribute coverage nor receive a shadowing finding. An invalid
value excludes its whole rule. Sibling rules retain their original positions.
Results retain chart and revision, identify the Job and source document,
and follow template path, numeric document index and rule order. Code lists
and covering positions are unique and numerically sorted.

## Bounds and evidence

The inventory helper validates chart and revision binding, source locations,
resource identities and its limits of 10,000 templates, documents and report
entries each. This check accepts up to 10,000 rules across reviewed Jobs,
20 per Job and 255 input values per supported predicate before deduplication.
Exceeding a bound throws `invalid normalized input`.

All evidence is capped at `static_tool`. The caller establishes render provenance
and completeness. The helper does not render charts, validate cluster support,
inspect Pods, simulate Job execution or retries, or predict which action will
occur in a deployment.
