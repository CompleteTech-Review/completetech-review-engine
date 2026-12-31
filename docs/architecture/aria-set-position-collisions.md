# ARIA set position collisions

`detectAriaSetPositionCollisions` checks a bounded list of caller-normalized,
visible members with explicit positive `aria-posinset` values. A collision is
reported only when two or more distinct member identities share the same
position under one resolved owner and at one hierarchy level. Owner and level
identities keep sibling lists and nested tree levels independent. Repeated
observations of one member count once, and position gaps are valid for
virtualized lists.

Every member carries a source location and a completeness flag. An incomplete
set does not erase a collision already witnessed among visible members;
`incompleteSets` reports each affected resolved owner and level once. A missing
owner is counted as inconclusive and cannot be grouped. Diagnostics contain a
stable member-sorted witness list with source attribution and use the existing
exact tool, version, rule, and WCAG mapping. Unmapped rules remain explicitly
unmapped with no WCAG criteria.

Inputs are limited to 1,000 member observations. Identities are bounded to 128
characters, paths to 512 characters, positions and source coordinates to safe
positive integers. Invalid or sparse input rejects the call. This helper does
not derive implicit positions, calculate set size, inspect a DOM, resolve
ownership, or run a checker. The caller must establish normalized identities,
visibility, completeness, provenance, and the binding between source locations
and the reviewed snapshot. It is an internal evidence helper and adds no package
export or external integration.
