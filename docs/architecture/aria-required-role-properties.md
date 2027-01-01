# Offline ARIA required role properties

`checkAriaRequiredRoleProperties` checks caller-normalized elements against a
caller-supplied, versioned inventory of role/property requirements. Each inventory
rule names a role, required property and static rule identity. The check does not
ship a role database or decide which inventory is authoritative. Its `mappingVersion`
must exactly match the supplied WCAG mapping version.

An element has a resolved, ambiguous or unknown role. For a resolved role, each
inventory requirement is `present`, `missing` or `unknown`. A statically present
attribute counts as present regardless of its value, including `false`. A dynamic
value is unknown. An absent property is missing only when the normalized attribute
list is complete; possible spreads or other unenumerated props make absence unknown.
Ambiguous roles produce unknown observations for each candidate role's requirements.
Unknown roles have no safely applicable role requirements to report.

Only definite missing properties are passed to `mapAriaRuleEvidence`. Mapping uses
the exact caller-supplied tool, tool version and inventory rule identity. Mapped
findings retain the mapper's WCAG criteria; unmatched rules remain explicitly
unmapped with no criteria. Present and unknown observations have no evidence
finding. All findings are Tier 0 `static_tool`; the caller remains responsible for
authenticating execution and binding normalized data to the source snapshot.

The function performs no parsing, browser interaction, role-name resolution,
prohibited-state checking or remediation. It does not infer required properties for
roles absent from the inventory. Repeated element IDs are allowed because identity
is scoped by source path; output retains both path and ID. Invalid normalized input
is rejected as a whole, and caller values are not included in the error.
