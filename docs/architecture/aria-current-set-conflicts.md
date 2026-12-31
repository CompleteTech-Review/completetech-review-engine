# ARIA current set conflicts

`detectAriaCurrentSetConflicts` checks caller-normalized observations for explicit
navigation or step sets. Callers provide a document identifier, a set identifier,
an element location, and a resolved `aria-current` state. Members are grouped only
by the exact `(document, set)` pair; nearby elements and visual layout do not
establish membership. Breadcrumbs and other sets can be evaluated independently.

The evaluator treats `page`, `step`, `location`, `date`, `time`, and `true` as
current. An absent attribute and the resolved value `false` are not current.
Repeated observations at one coordinate do not multiply that coordinate in a
diagnostic. More than one current member produces one `multiple_current`
diagnostic for that set, retaining every distinct conflicting location and the
distinct current values. Diagnostics copy WCAG criteria from the supplied,
versioned mapping.

Unresolved expressions and caller-declared incomplete membership produce an
`incomplete_evaluation` diagnostic and set overall status to `incomplete`. Known
multiple-current conflicts remain visible alongside uncertainty. Empty input is
complete when membership is declared complete; it does not prove that a source
document has no omitted members.

The function accepts at most 1,000 observations, validates repository-relative
paths and bounded identifiers, and does not parse source, evaluate expressions,
discover set membership, authenticate extraction, or run an accessibility tool.
Its versioned output carries `evidenceLevel: 'static_tool'` as a Tier 0 evidence
ceiling for the supplied offline observations, not proof that a tool executed or
that the full page was inspected.
