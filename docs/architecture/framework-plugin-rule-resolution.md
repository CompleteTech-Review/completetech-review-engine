# Framework plugin rule resolution

`resolveFrameworkPluginRules` first delegates configuration source and execution
provenance checks to `selectFrameworkLintRules`, then checks those selected ESLint
rule IDs against an independently supplied inventory of plugin packages, versions,
explicit rule namespace aliases and exported rule names. Core rules are listed
separately. Namespaces keep plugins with the same local rule name distinct, including
scoped namespaces such as `@scope`; no plugin is imported and no repository config
is loaded.

The inventory's package versions must match the execution fixture's observed plugin
versions. A complete inventory can identify a selected rule whose export is absent
as `missingRuleIds`, including after an upgrade. An incomplete inventory returns
unknown, so an unobserved rule is never described as confirmed missing. Malformed
or ambiguous inventory is also unknown. Results are deterministic and capped at
`static_tool` evidence.

The inputs are supplied by a caller and are not independently authenticated here.
This private module adds no tool execution, package export or runtime wiring; a
trusted production inventory and execution attestation remain the caller's job.
