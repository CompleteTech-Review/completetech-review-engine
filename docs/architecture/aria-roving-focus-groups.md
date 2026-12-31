# Static ARIA roving focus groups

`evaluateAriaRovingFocusGroups` evaluates caller-normalized item memberships for widgets explicitly declared to use the `roving-tabindex` pattern. Each item supplies its owning widget identities, rendered state, enabled state, caller-supplied eligibility, effective sequential tab-stop state, completeness flags and source location. Widgets using `aria-activedescendant` or another focus pattern are excluded.

Memberships are grouped by widget identity and rendered state, so nested widgets and independent states are evaluated separately. Repeated membership of one item in the same widget is collapsed. A group with more than one enabled, eligible tab stop reports each participating element. A group with no eligible enabled tab stop is reported only when both membership and effective focusability are complete; incomplete groups suppress that conclusion and increment `incompleteGroups`. Disabled or caller-ineligible items do not count as reachable stops.

Diagnostics retain element locations and use `mapAriaRuleEvidence` with a caller-supplied versioned mapping. Invalid identities, unknown widget memberships, conflicting records at one source location and inputs above 1,000 widgets or items are rejected. Results are deterministic and capped at Tier 0 `static_tool` evidence.

The evaluator does not parse source, infer widget ownership or eligibility, simulate keystrokes, test focus transfer, or establish interactive accessibility conformance. The caller must normalize the rendered states and effective focusability and bind the supplied mapping to its authoritative version. A clean result describes only those normalized observations.
