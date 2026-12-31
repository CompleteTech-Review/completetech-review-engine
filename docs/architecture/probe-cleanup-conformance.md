# Provider probe cleanup completion conformance

`probeProviderCapabilitiesWithCompletion` exposes a bounded probe result separately
from its cleanup completion. The result can resolve with a capability profile or
reject with a normalized provider error while adapter work remains outstanding.
Completion stays pending until every reported operation settles, including work
registered by an earlier pending cleanup before that cleanup settles. Cleanup
rejections do not replace the probe outcome or expose cleanup diagnostics.

The focused offline suite uses a deterministic local adapter to hold invoke work,
stream work, nested late-registered work, and iterator `return()` independently.
It releases these operations in both orders and checks successful usage totals,
failure without a capability receipt, sanitized errors, rejected cleanup, and
cancellation during a pending `next()`. Iterator closure occurs exactly once.
These cases exercise adapter cleanup tracking; they are separate from
[stream progress and event budget](probe-stream-progress.md), which bounds yielded
events and text bytes. The tests use no credentials, registry writes, live
transports, or tool calls.
