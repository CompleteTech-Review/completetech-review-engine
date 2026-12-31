# Design token state distinction

`compareDesignTokenStateDistinction` compares caller supplied, complete normalized
before and after theme inventories for explicit component state pairs. Each pair
identifies two states and their source file, line and token key. For each theme
present and complete on both sides, the comparator resolves aliases within that
theme and reports a pair only when both before colors resolve to different values
and both after colors resolve to the same value. Equal values are compared by
normalized opaque sRGB hex, so separate alias paths and separate terminal keys can
still produce a collapse.

The supported terminal color syntax is six digit `#RRGGBB` or eight digit
`#RRGGBBFF`; alpha must be fully opaque. Values are case normalized. Other CSS
color syntax, missing or invalid references, cycles, and incomplete inventories
cannot support a conclusion and are skipped. A token cannot contain both an alias
and a color. Malformed records, duplicate theme or token keys and oversized input
are rejected. Results are deterministic and carry a `static_tool` evidence
ceiling.

This helper does not extract source usages, resolve external references, execute a
sandbox, evaluate contrast, set a contrast threshold, or claim an accessibility
violation. Callers supply and authenticate complete inventories and explicit
component state pairs. It is offline comparison only; live integration and
broader color parsing remain outside this supported subset.
