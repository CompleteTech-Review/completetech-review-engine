# Gherkin rule transfer trace

`traceGherkinRuleTransfers` compares two caller-decoded Gherkin snapshots
(`before` and `after`) to trace retained scenarios that move between rules, or
into or out of a rule, even when no background step was edited. Scenarios are
matched solely by explicit caller-supplied `scenario.id`; titles and step text
are never used to infer identity.

Each scenario declares explicit `membership`:

- `{ scope: 'feature' }` for explicit feature-only scope, inheriting only the
  feature background.
- `{ scope: 'rule', ruleId }` for explicit membership in a rule declared in the
  same feature, inheriting the feature background followed by the rule
  background in order.
- `{ scope: 'unknown' }` when rule membership could not be determined by the
  caller.

For every retained scenario whose known membership changed, the projection
compares the effective ordered step identities (`lostStepIds`, `gainedStepIds`,
`retainedStepIds`, and `orderChanged`). Moving between rules with identical
backgrounds reports `backgroundChanged: false` and no affected requirement keys;
reordering shared steps sets `orderChanged: true` and `backgroundChanged: true`.
Moves into or out of a rule preserve unchanged feature background steps in
`retainedStepIds`. Scenarios with explicit feature-only scope on both sides are
not treated as unknown or reported as transfers.

When a retained scenario has `unknown` membership on either side, it is emitted
with `scope: 'incomplete'` and `backgroundChanged: null`, and missing
requirement links are downgraded to `unknown`. References from affected
scenarios (the union of `before` and `after` references) are passed to
`correlateRequirementTraceLinks`, keeping resolved links at `model_inferred`
attribution and retaining ambiguous targets. Missing links are `unknown`
whenever authorized inventory, either snapshot, or any emitted transfer scope is
incomplete.

This internal projection is bounded to 10,000 records per snapshot and linked
targets, with source lines capped at one million. Duplicate feature paths,
scenario IDs, rule IDs within a feature, and background step IDs within a single
feature or rule background are rejected, as are memberships referencing unknown
rule IDs. Non-retained scenarios (added or removed between snapshots) are
ignored. The module does not parse Gherkin, execute features, query GitHub
Projects, or verify that caller-supplied identities, memberships, or
completeness flags match repository state.
