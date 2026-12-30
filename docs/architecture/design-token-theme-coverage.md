# Offline design token theme coverage

`compareDesignTokenThemeCoverage` compares caller supplied base token and theme
inventories from before and after a revision. The caller supplies stable token
paths and a separate list of required theme names. A diagnostic is emitted only
when a previously declared explicit override is absent in a retained, complete
required theme while the corresponding base path remains present after the
revision.

The output distinguishes `missing-override` from `unusable-value`. The first
means the declaration itself disappeared. The second means a declaration remains
but the caller marked its value unusable. The comparator accepts no token values,
does not infer whether fallback to the base token is acceptable, and never makes
a rendering or visual claim. Every override diagnostic retains the exact token
path, theme identity and source coordinates for the base declaration and the
relevant theme declaration.

Removed required themes receive `theme-removed`. If either top-level inventory
is incomplete, the comparison is inconclusive and returns no diagnostics.
Incomplete or missing retained theme inventories are not treated as proof that an
override disappeared. Themes outside `requiredThemes`, inherited-only paths, and
paths whose base declaration was removed are ignored. Duplicate declarations at
the same path are accepted only when their coordinates and usability agree;
conflicting declarations are rejected. Results are sorted by required theme and
stable token path and do not depend on input order.

This internal helper performs no extraction or I/O. The caller is responsible for
authenticating source inventories, stable path normalization, completeness and
the required theme policy. It does not establish runtime fallback behavior or
visual correctness.
