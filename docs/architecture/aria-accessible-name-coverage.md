# Static accessible name coverage for AccessFirst

`evaluateAriaAccessibleNameCoverage` consumes normalized observations from the
pinned axe-core 4.10.3 `button-name` rule. Each observation must explicitly say
that the rule requires a name and report its computation status and repository
location. The helper does not inspect markup, infer failure from a missing
`aria-label`, execute a checker, or run a DOM.

Only an explicit `missing` status on a changed line becomes a diagnostic. A
`resolved` name, including one supplied by an external label, produces no
finding. Decorative content contributes no name by itself: it becomes a finding
only when the checker reports `missing`. Indeterminate, unavailable and
unsupported computations are counted as inconclusive. Observations outside the
changed lines are counted as unchanged and do not produce diagnostics.

Confirmed failures are passed to `mapAriaRuleEvidence`, which supplies exact
rule attribution and the caller's reviewed WCAG mapping. An absent mapping is
reported as unmapped with no WCAG criteria. Duplicate observations are
preserved. A checker identity or version other than the fixed pin is rejected;
the caller must authenticate execution and bind normalized observations,
mapping and changed lines to the reviewed repository snapshot. This helper
provides static Tier 0 evidence only and does not establish conformance or
assistive technology behavior.
