# Critical path enumeration oracle

`packages/planner/test/plan-critical-path-oracle.test.ts` checks the composed
`buildTriagedPlan` path calculation against a small independent oracle. The
oracle enumerates every root-to-sink path and selects the greatest duration,
then the lexicographically smallest complete key sequence. Its bounded fixture
set includes disconnected components, branching joins, zero-duration nodes,
equal totals and competing sinks. A mismatch reports the named graph and its
node data.

Each graph is sent through the real hierarchy, triage, task mapping and coverage
composition. Reordered hierarchy candidates, triage entries and blocker lists
must produce the same critical path. A non-Ready item's note is checked after
composition to ensure the result preserves the caller's readiness explanation.
The incomplete-duration case puts a missing duration in a disconnected
component and expects an incomplete result with the missing key and readiness
note retained.

The test also exercises dependency cycle rejection, a missing hierarchy task
mapping and a path sum above the safe integer range through `buildTriagedPlan`.
It uses offline fixtures and does not set scheduling dates, change proposed
sizes, set a target or write to GitHub. This verifies deterministic path
calculation and composition for these bounded cases; it does not establish
completeness of arbitrary proposals or integration with live plan publication.
