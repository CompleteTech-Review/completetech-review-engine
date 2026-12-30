# Fusion attribution replay

The review test `fusion-attribution-replay.test.ts` exercises the offline path
through the public `@ctr/core` exports. It builds a deterministic low-risk
allocation from synthetic selections using the repository's pinned specialist
manifests, passes the allocated eligible group to `runFusionRubrics`, captures
the single shared request, and splits a synthetic response with the allocated
membership and a fixed head SHA.

The replay checks one owned finding and one successful specialist with no
findings. It also checks reversed response order, an omitted member result,
owner mismatch and wrong head rejection. Mandatory `api-shield` and protected
`data-guard`, `threat-sentinel`, `trust-keeper` and `ship-ready` remain dedicated
allocation calls and stay outside the shared turn.

This demonstrates the offline attribution path and the existing eligibility
rules. The synthetic response does not establish model quality, corpus parity,
production execution, trusted manifest provenance or live membership/head
authorization. No budget preset or provider is enabled. Live integration and
measured quality evidence remain open for their owners.
