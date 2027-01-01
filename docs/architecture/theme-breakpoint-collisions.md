# Offline theme breakpoint collisions

`detectThemeBreakpointCollisions` is an internal `@ctr/evidence` helper for detecting
responsive breakpoint keys that were distinct in a prior complete theme inventory and
resolve to the same threshold in the current inventory. It reports declared responsive
ranges that consequently have zero width and groups repeated references by range,
component and source location. Alias paths are preserved for both thresholds.

The caller supplies ordered breakpoint token inventories and declared range uses for
each theme. Inventories are compared within the same exact theme name. A missing or
incomplete side is unassessed. Alias chains are resolved only within their own theme;
missing targets, cycles and terminals without numeric values and units are unassessed.
Decimal values are compared as normalized JavaScript finite numbers, so equivalent
spellings represented by the same number compare equal. Units must match exactly unless
the caller supplies resolved comparable lengths keyed by the exact normalized
`<value><unit>` spelling for every endpoint in the comparison.

The helper does not parse CSS, infer media query syntax, resolve cascade order, simulate
a viewport or prove rendered behavior. It only examines supplied declarations and
component references. It has no I/O and returns raw offline evidence capped at
`static_tool`; the caller remains responsible for authenticating the inventory,
establishing completeness and binding execution to its source. It is internal and is not
exported by the package entry point.
