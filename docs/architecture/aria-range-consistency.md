# Static ARIA range consistency

`evaluateAriaRangeConsistency` checks caller-normalized `aria-valuemin`,
`aria-valuemax` and `aria-valuenow` observations on elements whose resolved role
supports range values according to a caller-supplied, versioned mapping. This
module does not infer implicit roles, invent role defaults, parse source, run a
browser or produce a compliance verdict.

Each element supplies a repository-relative source location, its resolved role,
explicit observations for range attributes, and an `attributesComplete` flag.
Each attribute observation is tagged as `number` (finite numeric value, including
negative and decimal numbers), `missing`, `dynamic` or `unsupported`. Missing,
dynamic and unsupported observations remain distinct from `0`.

For a mapped role with `supportsRange: true`:

- Known numeric bounds where `aria-valuemin > aria-valuemax` emit
  `reversed_bounds` and suppress value comparisons against those reversed bounds.
- A known numeric `aria-valuenow` outside a known numeric bound emits
  `value_below_min` or `value_above_max` with `attribute: "aria-valuenow"`.
  Exact endpoints (`value === min` or `value === max`) are valid.
- Missing `aria-valuenow` (for example, indeterminate progress) is not coerced
  to zero and does not produce a value diagnostic, though reversed known bounds
  are still reported.
- Dynamic or unsupported observations and partial inventories
  (`attributesComplete: false`) mark coverage incomplete without suppressing
  inconsistencies proven by other known numeric observations on the element.

Mapped roles with `supportsRange: false` are ignored after input validation.
Roles absent from the supplied mapping emit `unknown_role` and mark coverage
incomplete. Duplicate range attributes, duplicate role rules, non-finite numbers,
malformed paths, invalid identifiers and inputs above the fixed 1,000 item bound
are rejected.

Diagnostics retain the input location, are sorted deterministically by path,
line, column, role, code and attribute, and copy WCAG references only from the
matching caller-supplied role rule. Output includes the mapping version and caps
evidence at Tier 0 `static_tool`. No public package export is added.
