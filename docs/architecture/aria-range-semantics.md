# Static ARIA range semantics

`checkAriaRangeSemantics` complements `checkAriaValueContracts` by checking
numeric range consistency for bounded, caller-normalized ARIA widget
observations against an explicit, versioned role inventory. The inventory
supplies each supported role, optional caller-supplied numeric defaults for
omitted `aria-valuemin` and `aria-valuemax` attributes, and the exact rule
identity used for WCAG mapping. There is no built-in standards table or browser
execution; inventory provenance, review, and accuracy remain the caller's
responsibility.

Observations carry a repository-relative source location, an optional widget
identifier, an unambiguously resolved role (or `null` when unresolved), and
explicit `aria-valuemin`, `aria-valuemax`, and `aria-valuenow` declarations as
literal strings or `dynamic` markers. Literal values are parsed strictly as
finite decimal numbers (supporting zero, negative, decimal, and scientific
notation, normalizing `-0` to `0`); `NaN`, `Infinity`, overflow, units, hex
literals, and empty strings are reported as inconclusive (`invalid_number`).

- **Confirmed violations (`status: 'invalid'`)**: emitted only when the role's
  exact rule mapping supplies WCAG criteria. `inverted_bounds` is reported when
  effective `min > max` (including when `aria-valuenow` is omitted).
  `value_out_of_range` is reported when an explicit finite `aria-valuenow` is
  strictly less than `min` or strictly greater than `max`. Boundary equality
  (`now === min` or `now === max`) is valid.
- **Indeterminate widgets (`status: 'indeterminate'`)**: when effective bounds
  are valid (`min <= max`) and `aria-valuenow` is omitted, the widget is
  classified as `indeterminate_widget`, distinct from confirmed violations and
  inconclusive inputs.
- **Inconclusive observations (`status: 'inconclusive'`)**: version mismatches,
  unresolved roles (`null`), unknown roles, missing WCAG mappings, conflicting
  (duplicate) declarations for the same attribute on one widget, dynamic
  expressions, nonfinite or malformed numbers, and omitted bounds with unknown
  defaults remain distinct from confirmed violations.

Every diagnostic reuses `mapAriaRuleEvidence` for path/coordinate validation
and supplied WCAG associations, retaining Tier 0 `static_tool` evidence.
Diagnostics are sorted deterministically by location (path, line, column,
endLine, endColumn), optional `widgetId`, `role`, and original input order, so
multiple widgets on the same line never collide.

This module does not parse source, run external tools, inspect runtime DOM
state, or make browser or assistive technology claims. Inventories, mappings,
and observations are bounded to 1,000 items; each widget allows up to 16
declarations, and literal values are bounded to 4,096 characters.
