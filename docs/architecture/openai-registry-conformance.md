# OpenAI registry conformance evidence

This owned test joins the real `OpenAIProviderAdapter` to `RegistryRuntime` using
an explicit test local provider binding, a synthetic fixed model profile, a fake
registry store and intercepted `fetch`. It sends requests only through the
adapter's fixed `https://api.openai.com/v1/responses` transport, with the test
blocking any unmatched transport. The synthetic API key is used only in memory.

The probe proves the structured response and full streamed response both complete
before the runtime writes a passing capability record for the exact model and
connection revision. A subsequent ordinary invocation reads the stored healthy
state through the runtime admission path. The test also verifies denial after
revocation between probe requests, incomplete streaming, a response with a
mismatched model, and refusal to persist the observation. Failed probes cannot
become passing records or trigger later requests after an admission denial.

This evidence follows [ADR 0012](../adr/0012-provider-source-activation-boundary.md):
it is adapter invocation evidence with unattested transport provenance. It does
not establish live OpenAI conformance, commercial credential provenance, accepted
terms, retention eligibility, production deployment composition, or model
availability. Tool calls are unsupported by the current text port. Those decisions
and any live verification remain open to the project owner.
