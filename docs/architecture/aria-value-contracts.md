# Static ARIA value contracts

`checkAriaValueContracts` checks bounded, caller-normalized source observations
against an explicit, versioned inventory. The inventory supplies each supported
attribute and role pair, whether its value is one token or a whitespace-separated
token list, the allowed tokens, and the exact rule identity used for WCAG mapping.
There is no built-in standards table. Inventory provenance, review, and accuracy
remain the caller's responsibility.

Observations carry a repository-relative source location and either a literal
string or a dynamic marker. Adapters must normalize expressions to `dynamic`,
resolve a role only when it is unambiguous, and preserve the source location.
This module does not parse source, execute a browser, infer roles, or inspect ID
references. Token values are compared exactly; token lists split on whitespace
and check every resulting token. An unsupported attribute/role pair, unresolved
role, dynamic value, version mismatch, or missing exact WCAG rule mapping is
inconclusive. Invalid input rejects the call rather than producing partial output.

An invalid literal is a static finding only when the caller's exact tool and
version mapping supplies WCAG criteria. Valid and invalid findings reuse the
existing ARIA rule mapping path and retain Tier 0 `static_tool` evidence. A
mapping is caller supplied evidence metadata, not a new WCAG claim by this
validator. The caller must authenticate executed provenance and bind observations,
normalization, inventory, mapping, and reviewed source snapshot to that run. This
module does not establish conformance or runtime behavior.

The inventory, contracts, mappings, and observations are bounded to 1,000 items;
each contract allows 1–256 distinct tokens of at most 128 characters. Literal values
are limited to 4,096 characters. Identifiers and versions are limited to 128
characters, and locations use the existing ARIA
mapper's bounded repository-relative path and coordinate validation.
