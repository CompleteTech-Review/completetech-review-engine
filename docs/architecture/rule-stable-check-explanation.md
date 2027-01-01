# ShipReady rule stable check explanation

`explainShipReadyWithRequiredChecksAndRuleRevalidation` adds an internal
explanation entry point for callers that need check coverage to be evaluated
against a stable base branch ruleset. It accepts the existing ShipReady summary
and binding plus the rule revalidation reader contract. The summary is parsed
before any reader runs, and the returned explanation preserves that validated
summary and its computed decision.

The entry point delegates collection to
`assessRequiredChecksWithRuleRevalidation` and uses the same formatter,
sanitization, and output schema as `explainShipReadyWithRequiredChecks`. Both
rule snapshots must be complete and valid. The binding is checked around
collection, and the rule requirements are compared as a multiset of context,
integration, ruleset, and source identity. Reordering is stable; additions,
retirements, and integration rebindings produce unknown coverage. Partial or
unavailable rule data also produces unknown coverage with no fabricated missing
checks.

Stable rules retain ordinary passed, pending, failed, and missing
classifications. Integration identity remains visible in structured entries
and formatted blocker text, so same named contexts from separate integrations
remain distinct. The existing head revalidation entry point and its reader
contract remain available.

This is a read only composition over injected readers. It does not call GitHub
directly or prove live reader authorization, API visibility, or an atomic
snapshot. A ruleset or head change immediately after the final observation can
still race with a later action; callers remain responsible for authorization
and any subsequent action.
