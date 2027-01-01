# Asynchronous failure review contracts

The model-registry module joins the existing ResilienceGuard and RaceWatch prompt
templates to separate response contracts. Each contract carries the rubric reference
from its specialist manifest and keeps the supplied shared PR context as the first
prompt message. A retry-storm review and a deadlock review can therefore run as
separate turns over identical context.

ResilienceGuard findings cover `unhandled-failure`, `retry-storm`, and
`missing-timeout`. Every finding must include a concrete `failureScenario` and a
`recommendation`. RaceWatch findings cover `race-condition`, `deadlock`,
`ordering-risk`, and `unsafe-synchronization`; each includes `concurrencyEvidence`.
All model findings are open and capped at `model_inferred` by the existing core
schemas.

Each contract exposes a declarative wire schema for provider structured output.
`checkProviderRequest` compiles that shape before response use. The contract then
parses the complete findings array with the existing strict core schema, so invalid
late rows, unknown verdict fields, overlong scenarios and blank evidence reject the
whole result. This module does not register shared stages, activate providers or
change policy. It does not authenticate the shared context or establish provider
caching, a live model call, or independent evidence.
