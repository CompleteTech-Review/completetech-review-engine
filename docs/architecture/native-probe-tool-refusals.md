# Native probe tool refusal conformance

The Anthropic and OpenAI text adapters declare `tool_calls` unsupported because
the provider port represents assistant text only. Registry conformance coverage
now feeds each adapter otherwise valid structured probe output containing a tool
item, then a valid structured response followed by a streamed tool item. Each
case must fail the probe, persist an unhealthy result with no usage, and deny a
subsequent ordinary invocation for that model revision without another transport
request. Normalized failures are checked for leakage of tool arguments and body
text. A text only control confirms that each adapter can still pass the probe and
admit an ordinary call.

These are intercepted transport and synthetic store checks. They exercise the
real adapters and registry admission path but do not invoke a tool, activate a
provider, contact a vendor, or establish live conformance. As described by
[ADR 0012](../adr/0012-provider-source-activation-boundary.md), provider
availability, terms and retention review, production credentials, and live
verification remain open to the project owner.
