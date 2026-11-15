---
'@ctr/provider-runtime': minor
---

Add a bounded first-party Anthropic API transport with explicit policy admission,
local structured-output validation and truthful streaming failure/completion,
including rejection of empty text-block answers and unsupported own or inherited
request context.
Launch and live terms/conformance acceptance remain open.

Snapshot request properties and message entries once before validation and transport;
reject semantic stream updates after a terminal reason. Document all four adapter
operations in the explicit probe, including transport risk from faulty adapters.
