# ARIA sort ownership

`evaluateAriaSortOwnership` accepts caller-normalized header observations, an
executed-tool provenance assertion, the existing versioned ARIA rule mapping,
and changed source lines. Each observation supplies a resolved owner identity,
header role, normalized `aria-sort` value, dynamic-state flag, rule identity and
source location. Equal owner identities define one table or grid, so nested
structures remain independent when the caller gives them distinct identities.

`none` is inactive. Two or more active, non-dynamic headers for one resolved
owner are competing declarations. A diagnostic is emitted for each participating
header located on a changed line; an unchanged peer can therefore explain a
changed header without receiving a separate finding. Repeated identical
observations are collapsed. Conflicting observations at one source location are
rejected. Unresolved owners and dynamic sort attributes are counted as uncertain
and do not establish a conflict by themselves. Rules and source locations are
validated through `mapAriaRuleEvidence`; changed-line attribution uses the shared
`changed-lines` index and matcher. Missing rule mappings remain explicitly
unmapped with no WCAG criteria.

Inputs are bounded to 1,000 observations, use repository-relative paths and
positive source lines, and produce deterministic diagnostic ordering. Evidence
is capped at Tier 0 `static_tool`: caller-resolved identity and normalized
attributes are assumptions, and this result does not establish browser behavior,
conformance or that a checker ran. The helper does not execute a DOM, test
keyboard behavior, discover table ownership or infer WCAG mappings. The caller
must authenticate the execution, bind observations and mappings to the reviewed
snapshot, and supply an authoritative mapping.
