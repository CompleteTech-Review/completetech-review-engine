# Gherkin scenario split trace

`detectGherkinScenarioSplits` is an internal, offline projection that compares
complete `before` and `after` sets of effective requirement IDs per active
Gherkin scenario to detect lost co-occurrences. It uses existing SpecTrace
conventions (scoped identifiers containing `/`, bounded safe relative paths,
source line caps, deterministic lexicographical ordering, and `model_inferred`
attribution).

## Behavior

- **Inputs**: Caller-supplied `before` and `after` snapshots containing
  scenarios with explicit `scenarioId`, `path`, `line`, `name`, optional
  `ruleId`, optional `effectiveTags`, optional `active` flag (defaults to
  `true`), and `requirementIds` representing the effective requirement IDs
  after rule and tag inheritance.
- **Deduplication and inactive filtering**: Duplicate requirement IDs within a
  single scenario are deduplicated so self-pairs are never emitted. Scenarios
  with `active: false` are validated for structural integrity and excluded from
  active coverage sets.
- **Lost co-occurrence vs coverage loss**: For each unique unordered pair
  `[first, second]` shared by at least one active `before` scenario:
  - If either requirement is absent from all active `after` scenarios, the pair
    is excluded from `splits`, counted in `summary.excludedPairCount`, and the
    removed requirement appears in `excludedRemovedRequirements`. Whole
    requirement removals remain the concern of coverage-loss checks.
  - If any active `after` scenario (including a newly added replacement
    scenario) covers both requirements, the pair is not reported.
  - Otherwise, the pair is emitted in `splits` with all original active `before`
    scenario locations (`originalScenarios`), all current active `after`
    witnesses covering each requirement separately (`currentWitnesses.first` and
    `currentWitnesses.second`), and `evidenceLevel: 'model_inferred'`.
- **Bounds and determinism**: Snapshots are bounded to 10,000 scenarios and
  10,000 requirement references per snapshot, with source lines capped at one
  million. Unique pair enumeration from active `before` scenarios is bounded by
  `maxPairs` (default and hard cap `10,000`). Exceeding `maxPairs` returns
  `status: 'inconclusive'` with `reason: 'pair_limit_exceeded'` and
  `truncated: true`. Output ordering is independent of input order.

## Evidence limits

- **No claim of joint implementation**: Co-occurrence in a prior scenario does
  not imply that the specification requires joint implementation. Every result
  carries a `note` stating this limit and uses `evidenceLevel: 'model_inferred'`.
- **Incomplete inventory**: If either `before.complete` or `after.complete` is
  `false`, the projection returns `status: 'inconclusive'` with
  `reason: 'incomplete_inventory'` and does not report splits.
- **Caller-trusted inputs**: This module performs no Gherkin parsing, tag
  inheritance resolution, tool execution, or GitHub I/O. It trusts the caller's
  effective requirement IDs, active flags, source locations, and completeness
  assertions. It does not change public package exports or blocking policy.
