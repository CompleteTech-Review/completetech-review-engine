# Head edit specialist dispatch regression

`apps/worker/test/head-edit-specialist-dispatch.test.ts` exercises the offline
configuration regression through specialist execution. Its synthetic base policy
requires an agent that the proposed head policy removes. A source diff classified
as an ordinary source change does not independently select that agent, so the test
passes the resolved base policy into Core's `evaluateRoutingFloor` and derives the
dispatch selection from the resulting policy requirement.

The workflow uses the worker's scanner and specialist handlers with a pinned
synthetic inventory. It verifies that scanning and specialist review receive the
proposed head SHA, that the configuration reader was called only for the pinned
base SHA, and that an unavailable specialist pin becomes a failed workflow node.
The test is discovered by Vitest's normal worker test discovery; no CI configuration
or production admission path changes.

This establishes the resolver, routing-floor and offline dispatch behavior for the
fixture. It does not exercise a live GitHub base reader, production inventory or
admission binding, model execution, persisted workflow state, or deployed CI. Those
runtime integrations and their authorization remain outside this synthetic test.
