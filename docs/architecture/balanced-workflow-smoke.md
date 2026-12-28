# Offline Balanced workflow smoke

The [version 1 example](../examples/workflow-balanced-v1.json) defines a synthetic
trigger, fresh standard model turn, continued verification turn, and finish. The
schema already enforced graph validity, one finish and matching model identities
for continued turns before this work. This example and the offline runner exercise
the missing standard-then-conditional-verification sequence on two synthetic
fixtures. The provider, model, revision, limits and fixture inputs are illustrative,
not registered capabilities or recommended limits.

The runner accepts only that four-node shape and validates it with
`WorkflowDocumentSchema`. It calls the injected standard handler once and passes
its result and the fixture to an injected decision. A true decision calls the
verification handler once with that same result as continued context; a false
decision selects a separately validated graph with verification removed and finish
depending on standard. No node is marked successful without being executed.
Each recorded node must be ready under `replayWorkflowGraph`. A rejected standard
or verification handler records failure and prevents finish; a rejected or invalid
decision ends the run as failed without fabricating a node record. Completion is
an offline execution outcome, not review approval.

The runner hashes the JSON serialization of each selected in-memory graph for its
local replay ledger. The no-verification path changes the local graph and its digest
after the decision; this is a smoke harness projection, not a durable pinning or
canonical serialization protocol. Handlers and the decision are trusted test inputs;
the runner does not enforce timeouts, budgets, isolation or policy, or validate
review quality. It does not infer a verification threshold. An owner must decide
actual verification policy, and engineering must implement durable execution,
registry resolution, admission and mandatory disciplines before operational use.

The original product specification and the issue's corpus smoke set remain
unavailable. These two pinned synthetic fixtures do not establish corpus coverage,
everyday suitability, tier mapping, production readiness or section-by-section
parity. No vendors, publication or live services are exercised. ADR 0001 retains
mandatory disciplines and inherited policy.
