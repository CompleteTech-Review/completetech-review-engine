# Design token theme unit parity

`compareDesignTokenThemeUnitParity` is a private offline evidence helper for checking
whether an explicitly selected token path resolves to compatible dimension units across
explicitly required sibling themes at one revision. Callers provide the inventory,
token families and allowed unit groups. Theme names and token paths are exact and
case-sensitive; aliases resolve within their own theme and only terminal definitions
with `type: 'dimension'` and a unit can establish evidence.

A family is compatible when every required theme resolves and all resolved units are
members of at least one allowed unit group. The helper never converts values, assumes a
scale, interprets token values or infers rendering defects. Missing themes, incomplete
inventories, missing references, alias cycles, non-dimension terminals and missing units
remain inconclusive and produce no conflict diagnostic. On a proven conflict, each
required theme is reported with the family token path and terminal definition's source
file and line. Output order is deterministic.

The result's evidence ceiling is `static_tool`. This helper performs no tool execution
and does not change package exports or runtime wiring.

Inputs are bounded to 500 themes, 20,000 tokens, 5,000 families, labels of at most 1,024
characters, one million total label characters and one million alias steps. Duplicate
theme names, token paths, families, required themes or units in a group are rejected.
