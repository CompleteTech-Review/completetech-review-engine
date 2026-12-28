# Offline custom workflow smoke

The [version 1 example](../examples/workflow-custom-v1.json) is a synthetic custom
DAG with a fork and join. The offline `runCustomWorkflowSmoke` helper is internal
to core and is not registered as a preset or exported from the package entry point.
Its tests run clean and changed synthetic fixtures through injected handlers, check
actual execution traces and terminal outcomes, and exercise partial resumption.

The caller supplies the requested tenant, a trusted approval scope, and an
independently trusted document identity (key, version, lowercase SHA-256 digest).
The runner compares the approval with both the tenant and identity, hashes the exact
UTF-8 JSON bytes, parses them with `WorkflowDocumentSchema`, and checks the parsed
key and version. Whitespace changes the digest. An optional completion ledger must
match the identity and pass `replayWorkflowGraph` validation before any handler is
called. The caller must obtain approval and identity independently from trusted
sources and bind the ledger to the same tenant and run: this helper authenticates
none of them, stores nothing, and does not implement policy or approval.

Ready nodes run one at a time in sorted ID order, with a copied node passed to the
injected handler. Each handler returns succeeded or failed; failures prevent dependent
nodes but independent ready nodes still run. A thrown exception or invalid return
aborts the call; no durable ledger is written. The returned ledger is a copy, so the
caller must coordinate execution and durable recording if it uses this example for
experiments. Concurrent calls may duplicate work, and an interrupted handler may
have side effects without a recorded result. Handlers and fixture data must be
synthetic and side-effect-free. Publisher nodes are rejected. The helper does not
implement node-specific semantics, budgets, vendor calls, admission, publication,
or review approval; a successful finish is only a smoke outcome.

The schema and replay already enforced graph validity, pin matching against a ledger,
and dependency-aware completion before this work. The example demonstrates those
properties with an approval-scope check and synthetic execution, not production
suitability or the unavailable original specification's section 14 sequence. The
real corpus smoke set has not been run. Integration with trusted identity, policy,
production execution and real corpus evaluation remains future work; mandatory
inherited policy described in [ADR 0001](../adr/0001-launch-market.md) still applies.
