# ShipReady complete source envelopes

`assessRequiredChecks` now requires an explicit boolean `true` (`=== true`) on the `complete` field of both the base-branch rules source envelope and the Checks inventory source envelope.

Previously, the guard relied on JavaScript truthiness (`!rulesSource?.complete || !checksSource?.complete`). Any malformed truthy value such as `'true'`, `'false'`, `'1'`, `1`, or `2` passed the check. That let a partial inventory turn into a `missing` blocker, an empty rules projection turn into `ready`, or a matching run look `ready` even though completeness was never asserted as boolean `true`.

Any source whose `complete` property is missing, `false`, a string, a number, or any other non-`true` value now returns `{ status: 'unknown', checks: [] }` with no fabricated checks. Complete-source classification of failed and missing checks, `integrationId` matching, ruleset provenance, and mixed-result precedence (`unknown` overall while preserving known blockers) are unchanged. Network readers and merge policy are unchanged.
