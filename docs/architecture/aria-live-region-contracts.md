# Static ARIA live region contracts

`evaluateAriaLiveRegionContracts` compares caller-normalized before and after
observations by stable element identity. Each observation supplies its resolved
role, effective live mode, whether that mode is inherited or explicit, attribute
inventory completeness, and source location. Effective values are supplied for
each element, so nested scope resolution is the caller's responsibility.

The caller also supplies a versioned role mapping with each role's live default,
rule identifier, and WCAG references. Both snapshots must name that exact mapping
version. A retained element is reported when a known polite or assertive effective
mode becomes off; the finding carries the after location, mapped rule and WCAG
references, and whether the off value is inherited or an explicit override.
Changing between polite and assertive is not silence. Removing an explicit value
without changing the effective value, including when the role default is
equivalent, is not reported.

Unknown roles or settings, incomplete attribute inventories, unmatched identities,
and mapping version mismatches make coverage incomplete and suppress conclusions
where the input is insufficient. Duplicate identities and malformed normalized
input are rejected. Results are deterministically sorted and capped at Tier 0
`static_tool` evidence. This contract makes static-tool claims only; it does not
establish browser behavior, assistive technology behavior, or mapping authority.
The caller must resolve roles, compute effective values across nested scopes, and
provide trustworthy identities, locations, inventory completeness, and mapping.
