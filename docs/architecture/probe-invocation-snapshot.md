# Capability probe invocation snapshots

The capability probe captures the adapter provider identity and capability flags once before validation. It uses that captured provider for error handling, invocation checks, and the returned receipt.

After the structured invocation, the probe reads each response field once. It bounds and parses the captured text, then compares the schema parsed captured output with that parsed text result. Mutating getters, inconsistent output, oversized text, or field read failures reject through the sanitized provider error path before streaming can start, so they cannot produce a successful receipt.

The existing deadline, usage accounting, and `tool_calls` unsupported status are unchanged. Offline fake adapter tests cover changing identity, changing values on repeated reads, inconsistent verdicts, oversized text, sanitized read failures, and a successful mock probe. This evidence is limited to local adapter invocation. Live provider conformance and terms eligibility remain open for the authorized owner review.
