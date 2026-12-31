# Static ARIA heading level contract

`evaluateAriaHeadingLevelContract` checks normalized elements against a
versioned role mapping supplied by the caller. Roles are already resolved; this
helper does not parse markup, infer implicit roles, inspect a browser or judge
the document outline. A mapped role can state whether it requires an explicit
`aria-level` and supplies the WCAG references copied to any diagnostic.

For a role that requires an explicit level, a present value must use canonical
positive integer syntax (`1`, `2`, and so on). Values such as an empty string,
zero, a fraction or a leading zero are reported as invalid. There is no
six-level ceiling. A missing value is reported only when the attribute
inventory is complete and the caller has not supplied an independently
established native heading level. Invalid present values remain reportable
even when the rest of the attribute inventory is incomplete. Such incomplete
inventories mark the result incomplete and suppress only missing-value claims.
Roles not mapped as requiring an explicit level are ignored.

Inputs are bounded to 1,000 roles and elements, strings and locations are
validated, and diagnostics are sorted by source location and finding fields.
Repeated observations are preserved. The output is capped at Tier 0
`static_tool`; complete coverage means only that the supplied normalized
observations were evaluated. It does not establish conformance, native heading
semantics, outline quality, mapping authority or browser behavior. The caller
must resolve roles, provide trustworthy source locations and attribute
completeness, and establish any native heading level independently.
