# Offline probe requirement fixtures

`checkProbeRequirements` evaluates synthetic observations supplied by its caller.
The required model ID and model version are paired with the exact connection ID
and connection version. Evidence for any other binding is treated as missing.

The caller names the required capabilities and, when context is required, its
minimum token count. Structured output needs an explicit observed result. Tool
support needs a completed synthetic call/result round trip with matching call
identity. Context needs an accepted token measurement at least as large as the
requested count; advertised model limits do not count as evidence.

The result reports each capability as verified, missing, or insufficient. It
contains no prompt, structured response, tool argument, or tool result body. This
is a pure offline fixture check: it does not invoke an adapter, change the durable
receipt schema, update registry health, activate a model, or make external calls.
It does not establish endpoint conformance or live provider behavior.
