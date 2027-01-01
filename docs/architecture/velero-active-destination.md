# Velero active destination coverage

`reviewVeleroActiveDestination` combines required-target schedule membership with
storage-location resolution for one caller-supplied revision. A target is `covered`
only when one schedule identity explicitly covers it, is unpaused without a
contradictory observation, matches the requested revision, and resolves to an
observed storage location. Schedule identity is the namespace and name pair.

Overlapping schedules are evaluated independently. A paused schedule with a valid
destination cannot complete an active schedule whose destination is missing. A
unique default location may resolve a schedule with no explicit location. Duplicate
observations with contradictory pause or destination data remain uncertain. Missing
references become confirmed `gap` evidence only with a complete matching inventory;
incomplete inventory, unknown target membership, unresolved defaults, and stale
revisions remain `unknown`. Individual schedule reasons and storage statuses remain
visible in each target result.

Inputs use bounded normalized identifiers and arrays from the two underlying
RecoveryGuard checks: at most 1,000 requirements, schedules, and locations, 1,000
target IDs per schedule, and 10,000 total target references. The caller must
authenticate observations and bind requirements, inventory, schedules, completeness,
and revision to the same snapshot. Output ordering is deterministic and inputs are
not mutated.

This is configuration evidence only. It does not show that backups ran, succeeded,
produced available objects, or can be restored. It performs no cluster access or
restore drill and remains `model_inferred`. The helper stays internal to
`packages/evidence`; exports, manifests, and runtime activation are unchanged.
