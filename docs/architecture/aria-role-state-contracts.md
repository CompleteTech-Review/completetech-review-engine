# Static ARIA role state contracts

`evaluateAriaRoleStateContracts` checks caller-normalized elements against a
versioned mapping supplied by the caller. A mapping lists explicit role names,
required ARIA attribute names and prohibited attribute names. The validator does
not load a role registry, infer implicit roles, parse source, execute tools or
verify browser behavior.

Each element carries a repository-relative source location, its resolved role,
the names of attributes observed on that element, and an explicit
`attributesComplete` flag. Attribute presence is determined by name alone; an
observed boolean state such as `aria-checked="false"` is present. A missing
required attribute is reported only when the inventory is complete. An
incomplete inventory suppresses missing-attribute conclusions and marks
coverage incomplete. A role absent from the supplied mapping emits an
`unknown_role` diagnostic and also marks coverage incomplete, distinct from an
incomplete inventory.

Conflicting required and prohibited rules, duplicate rule entries, malformed
locations, invalid identifiers and inputs above the fixed 1,000 item bounds are
rejected. Diagnostics retain the input location and are sorted by path, line,
column, role, code and attribute. Repeated roles at different source locations
remain separate findings. WCAG references are copied only from the matching
attribute rule; omitted mappings yield an empty list.

The output is capped at Tier 0 `static_tool`. Complete coverage means the
provided normalized elements were evaluated against the supplied mapping. It
does not establish conformance, verify the mapping’s authority, claim a
browser-level result or imply that CI ran. The caller must resolve roles,
normalize attributes, attest inventory completeness and supply the authoritative
versioned mapping.
