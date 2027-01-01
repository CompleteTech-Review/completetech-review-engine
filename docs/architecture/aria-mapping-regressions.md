# Static ARIA mapping regression comparison

`compareAriaMappingRegressions` compares two explicitly versioned caller supplied
WCAG rule tables against the same caller-authenticated execution provenance and
normalized observations. It invokes `mapAriaRuleEvidence` once for each table;
that existing mapper remains the authority for table validation and exact
checker, tool version and rule matching. The adapter does not execute a checker
or define WCAG mappings.

For each observation mapped by the earlier table, the comparison reports a rule
that becomes unmapped, WCAG criteria removed from its mapping, or a changed
static finding category (`semantics` or `aria`). It preserves checker identity,
rule and source location, including duplicate observations at the same location.
Criteria are compared as sets, so a reorder is not reported as a loss. A rule
that was previously unmapped and becomes mapped is not a regression. Exact tool
and tool version matching is inherited from the mapper, keeping results for
unrelated checker versions separate.

Both output mapping versions are retained. Diagnostics carry Tier 0
`static_tool` evidence only, conditional on the caller authenticating execution
and supplying trustworthy observations and reviewed mappings. This result does
not establish mapping accuracy, accessibility conformance, a clean review, or
runtime behavior. Malformed, duplicate or conflicting table entries are rejected
by `mapAriaRuleEvidence` with its fixed invalid-input error. The module is
internal and does not change package exports.
