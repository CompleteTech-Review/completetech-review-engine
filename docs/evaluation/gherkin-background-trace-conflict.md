# SpecTrace Gherkin Background Trace Conflict

`detectGherkinBackgroundTraceConflicts` is an internal offline helper in
`@ctr/evidence` that reports conflicts between inherited `Background` `Given`
preconditions and concrete `Scenario Outline` `Given` setup for
requirement-linked example rows.

## Scope and boundaries

- **Evidence level:** All diagnostics and the top-level result are marked
  `model_inferred`. Nothing implies that scenarios executed or passed.
- **No prose parsing or execution:** Callers supply already parsed, normalized
  `Given`/`When` steps with explicit `subject` keys and literal or example-column
  values. Arbitrary step prose is never parsed, and no steps are executed.
- **Declared single-valued preconditions only:** Conflict checks run only for
  `given` steps whose `subject` appears in `singleValuedSubjects`. Later `when`
  transitions and undeclared subjects are ignored as preconditions.
- **Feature and Rule scoping:** Inherited preconditions are collected from the
  outline's feature `featureBackground` and, when `ruleId` is provided, only
  that rule's `background`. Unrelated rule backgrounds never leak.
- **Raw value redaction:** Column bindings are resolved in memory to compare
  equality and are never emitted in conflict or unresolved-binding diagnostics.
- **Requirement authorization:** Example rows are expanded and correlated
  through `correlateGherkinOutlineTrace`. Only rows with at least one resolved
  authorized requirement emit conflicts. Ambiguous and missing/unauthorized
  references are surfaced in `ambiguous` and `missing` and excluded from
  `conflicts[].requirements`.
- **Missing bindings:** Missing column bindings on a row are recorded in
  `unresolvedBindings` with `reason: 'missing_binding'` without fabricating
  values or reporting false conflicts.
- **Internal module:** The helper stays unexported from
  `packages/evidence/src/index.ts` until an upstream parser and tool runner
  contract are integrated.

## Covered cases

The Vitest suite at
`packages/evidence/test/gherkin-background-trace-conflict.test.ts` covers:

- A conflict introduced in only one `Examples` block with raw example values
  excluded from serialized output.
- Identical repeated assignments and undeclared multi-valued subjects.
- Feature and Rule background scoping with unrelated rule backgrounds.
- Ignoring later `When` transitions on the same subject key.
- Missing column bindings reported in `unresolvedBindings`.
- Ambiguous requirement link keys and unauthorized/missing references withheld
  from `conflicts`.
- Invalid input rejection for unknown `ruleId` references.
