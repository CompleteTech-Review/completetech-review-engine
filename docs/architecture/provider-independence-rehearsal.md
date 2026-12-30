# Provider independence rehearsal

This offline scenario carries observations from the registry's real Anthropic and
OpenAI probe paths into `validatePinnedTierCapabilities`. Each passing observation
is paired with the exact model ID and version and the connection ID and revision
captured when `recordProbe` runs. Only those passing records supply the synthetic
streaming and structured output flags; canonical model identities and vendor
fingerprints remain independently supplied readback data.

The scenario accepts a deep and verifier tier backed by distinct model identities
and provider fingerprints. It rejects reuse of one canonical identity through a
second alias, a deep fallback that shares the deep tier's vendor with the verifier,
and a stale model revision without an exact alias/evidence record. A real failed
probe is recorded as failed and cannot supply capabilities. A credentialless mock
fingerprint by itself also cannot supply the missing alias entry or vendor pass.

All vendor requests are intercepted locally and use synthetic credentials. This
demonstrates the offline adapter invocation path and tier composition only. Per
ADR 0012, live provider conformance, terms and retention eligibility, production
availability, and live error behavior remain unproven and require project-owned
provider evidence before activation.
