# Offline Comprehensive workflow smoke

The [version 1 example](../examples/workflow-comprehensive-v1.json) is a synthetic
four-node template. The core smoke runner validates it with `WorkflowDocumentSchema`,
then constructs one bounded specialist node per distinct identity in the union of
the caller's resolved applicable and mandatory sets. Identical duplicates collapse;
conflicting definitions are rejected before any handler runs. Empty sets and more
than 124 specialists are rejected. Each finish depends on every specialist, so a
failed branch or missing evidence prevents completion. The branch concurrency limit
comes from the template. Specialists run in sorted batches and every branch is
attempted, even if another fails.

Each supplied specialist includes a pinned manifest version, per-node limits and
an explicit list of required evidence identifiers. The injected offline handler
returns available evidence identifiers; missing identifiers, exceptions and invalid
returns fail that specialist. The `maxCostMicrousd` ceiling is checked against
measured fixture results only (`{ evidence, costMicrousd }`); the cost is simulated
fixture accounting, not provider billing (see
[comprehensive-cost-bound.md](comprehensive-cost-bound.md)). Each specialist's
`timeoutMs` is enforced from invocation and an expired branch fails; stopping the
wait does not stop external work (see
[comprehensive-specialist-deadlines.md](comprehensive-specialist-deadlines.md)).
The runner hashes the constructed JSON document for its replay ledger and uses
`replayWorkflowGraph` before scheduling and after completion. The hash pins the
graph for this local run; evidence requirements and handler outputs
are caller-supplied and are not attested by the graph digest. The trace records actual
node starts, not completion order. A successful finish is a smoke outcome, not
review approval.

The test uses clean and changed synthetic fixtures, overlapping mandatory identities,
missing evidence, a failed branch, invalid input and bounded concurrency. Existing
schema and replay already provided graph validation, pinned ledger checks and failed
ancestor propagation. This addition exercises those contracts but does not resolve
applicability or mandatory policy, validate evidence provenance, perform real reviews,
register a preset, publish, or run the unavailable corpus. The original §14 source
is unavailable, so exact specification parity is unproven. Before operational use,
engineering must integrate trusted policy and manifest resolution, evidence validation,
actual execution limits and durable scheduling; the owner must determine acceptance
against the original specification and corpus when available. See
[ADR 0001](../adr/0001-launch-market.md) for the requirement to preserve mandatory work.
