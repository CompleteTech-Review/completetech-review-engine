# Theme state palette permutation

`compareThemeStatePalettePermutation` is an internal VisualGuard comparison that
reuses the explicit theme, token, and component state usage shapes from
`design-token-state-distinction`. It compares only caller-paired states within the
same theme and reports a `state-colors-swapped` diagnostic when both base colors
resolve to distinct opaque sRGB hex values and the head colors are their exact
exchange. Both state usage locations (`file`, `line`, `state`, and token `key`) are
preserved in canonical state order.

Validation, resource limits, color normalization, alias resolution, and cycle
detection are shared with `compareDesignTokenStateDistinction`. Direct swaps,
alias-mediated exchanges, and multi-hop alias chains are resolved to normalized
six-digit uppercase `#RRGGBB` values (accepting opaque eight-digit `#RRGGBBFF`).
Representation-only changes, unchanged themes, previously equal colors, collapses,
and ordinary palette replacements do not produce a diagnostic. Missing themes,
incomplete inventories (`complete: false`), dangling aliases, cycles, missing
tokens, and unsupported color syntax remain inconclusive and are skipped.

Results are deterministic and carry a `static_tool` evidence ceiling. They record
static evidence of an exact color exchange between two paired states only: this
comparator does not infer author intent, evaluate contrast, declare accessibility
failures, or change blocking policy.
