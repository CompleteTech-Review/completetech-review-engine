# SpecTrace Gherkin step phase changes

`compareGherkinStepPhaseChange({ previous, head })` compares two local snapshots
inside `packages/evidence`. It can find a lost assertion even when
[step order](gherkin-step-order-delta.md) stays the same and
[other outcomes](gherkin-step-outcomes.md) remain.

For example, changing only the first keyword affects three steps.

| Stable step ID | Previous keyword | Head keyword | Effective phase |
| -------------- | ---------------- | ------------ | --------------- |
| receipt        | Then             | When         | Then → When     |
| email          | And              | And          | Then → When     |
| tax            | But              | But          | Then → When     |
| refund         | Then             | Then         | Then → Then     |
| credit         | And              | And          | Then → Then     |

Each of the first three changes has `assertionLost: true`. The `source` for
all three is `receipt` in both revisions. The explicit `Then` at `refund`
starts a new chain.

## Input and matching

Supply one entry in `scenarios` per parsed Scenario or Scenario Outline
definition. Each has a stable `id`, `path`, `line`, `name`, normalized
`references` and `steps`. Match scenarios by ID across revisions and steps by
ID within each matched scenario. A rename, move or repeated step body never
determines correspondence. Separate outlines can reuse step IDs.

Each step needs an ID, a positive source line and a normalized `keyword`.
Scan each definition independently in ascending line order, starting with
no phase. Each `given`, `when` or `then` sets the phase for itself and
subsequent `and` and `but` steps. Resolve the entire definition before
matching steps, so an added, removed or moved keyword can affect a retained
follower. Optional `resolvedKeyword` metadata must be a phase or `unknown`
and must agree with explicit keywords. It cannot override inheritance.

Only a change between two known phases on a retained step produces a finding.
Each change carries both scenario locations and the step's line, written
keyword, effective phase and explicit source (step ID, line and keyword) in
each revision. `assertionLost` marks a change from `then` to `given` or
`when` for the listed `affectedRequirements`. It describes one step. Other
steps and scenarios may still assert the same requirement.

## Links and uncertainty

The caller must authorize each revision's `authorizedTargets`, bind the inputs
to the right snapshots and supply accurate completeness flags. Only
[uniquely correlated links](requirement-trace-links.md) retained with the
same kind, fully scoped identifier and optional source in both revisions
qualify. Repeated links are deduplicated. A missing or retargeted link cannot
support a finding. Without a shared link there are no changes to report.

- Duplicate scenario IDs or locations (path, line, name), duplicate step IDs
  or tied step lines within a definition, ambiguous links, `parseComplete: false`
  on a revision or scenario, and `stepInventoryComplete: false` exclude the
  affected scenario. A revision with `inventoryComplete: false` excludes every
  referencing scenario, even for listed targets.
- `assessedScenarioIds` lists retained scenarios that pass those checks.
  For linked comparisons, a leading conjunction or a `star` (`*`) step has
  unknown phase. A star interrupts inheritance until an explicit keyword.
  These steps and any unresolved followers appear in `unassessed` with their
  revision and location. Other known steps remain comparable.
- Malformed inputs and oversized revisions are rejected. The limits match
  the order comparison at 1,000 scenarios, 1,000 targets, 500 steps per
  scenario, 10,000 steps and 10,000 references per revision.
  Changes sort by scenario and step ID. Diagnostics sort by revision, scenario,
  reason, step, reference and location. Each list is capped at 1,000 with
  `totalChanges`, `totalUnassessed` and `truncated` describing the full counts.

## Unsupported cases

The caller handles parsing, dialect normalization, stable identity assignment
and reference extraction. Mark incomplete parses when those inputs cannot be
established. This comparison does not expand Examples, inherit Background
steps across definitions, infer meaning from text, inspect step implementations
or fetch GitHub data. Output excludes step bodies and target payloads.
All findings are static `model_inferred` evidence. The result sets
`representsTestExecution: false` and makes no claim about execution or success.
