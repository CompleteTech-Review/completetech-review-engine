# Offline browser feature joint support

`assessBrowserFeatureJointSupport` compares caller-declared feature pairs across a
stable target inventory and two pinned support tables (`beforeTable` and `afterTable`).
It reuses `checkBrowserCompoundFeatureSupport` for per-target conjunction evaluation
and `checkBrowserSupport` for individual feature support checks, without exporting
the helper from `@ctr/evidence`.

A pair is reported as `disjoint-support-regression` only when all of the following
hold under matching pinned table revisions:

- at least one target is a confirmed joint witness (`supported` for both features
  with no flags) before;
- every target in the inventory is definitively excluded (`incompatible`, meaning at
  least one feature is `unsupported`) afterward; and
- each feature still has at least one fully `supported` target individually afterward.

When any target retains joint support afterward, the pair is `shared-target-retained`.
When no target was a confirmed witness before and none was ambiguous, it is
`no-joint-witness-before`. When joint support is definitively excluded on every target
afterward and at least one feature is definitively `unsupported` everywhere, it is
`individual-support-lost`. Missing targets, missing tables, missing or mismatched
revisions, partial data, flag-dependent support, unknown statuses, and conflicting
table entries are treated conservatively as `indeterminate`.

Each target result preserves source coordinates (`repository`, `revision`, `path`,
`line`), reason codes, flags, and table revision for the preventing features in a
canonical order so reversed pair declarations produce matching per-target blockers.
Inputs are bounded to at most 500 pairs, 1,000 targets, and 5,000 pair-target
evaluations (matching the 10,000 requirement-target bound in the compound helper).
Duplicate targets and agreeing table rows are deduplicated; duplicate pair IDs and
sparse arrays are rejected.

This helper is offline and static (`evidenceLevel: 'static_tool'`). It does not fetch
browser support data, infer usage combinations, resolve Browserslist queries, or claim
runtime failure.
