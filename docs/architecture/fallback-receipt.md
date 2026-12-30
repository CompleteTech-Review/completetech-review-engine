# Recorded fallback substitution

`decideRecordedFallbackSubstitution` composes the versioned fallback list reader
with `decideFallbackSubstitution` and an injected compare-and-record port. The
trusted caller supplies the tenant, run, stage, decision identity and exact
approved list revision, together with a current model snapshot and current risk
and independence constraints. The reader result must match the requested list
ID and version. Members are passed to the selector in stored ordinal order.

For an eligible choice, the composition records the identity, list pin, exact
selected model reference, provider fingerprint and ordered rejected candidates
before returning a usable substitution. A compare-and-record port must atomically
return `recorded` for a new identity, `identical` for an exact retry or `conflict`
when that identity already names different receipt content. A conflict or
recording failure returns an incomplete result. An unavailable or drifted list,
invalid input or absence of an eligible candidate also returns incomplete.
No-candidate results retain the selector's rejection details for diagnosis.

The port is injected and this composition does not define fallback routes, invoke
providers, reserve capacity or establish durable production audit. Its recording
contract is exercised with an in-memory compare-and-record fixture only. A trusted
production composition must provide tenant authorization, current policy evidence
and a durable atomic recorder before treating receipts as production audit.
