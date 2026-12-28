# Incremental workflow smoke

The versioned [example](../examples/workflow-incremental-v1.json) is a synthetic
updated-PR graph: trigger, previous findings, changed-code verifier and finish.
The existing document schema and graph replay already validate and classify the
graph; the existing incremental planner already selects both rename paths and
all open findings at the new head. This runner connects those offline pieces. It
accepts only this four-node shape and a SHA-256 pin of the schema-parsed document
serialized with `JSON.stringify`; the caller supplies that pin. This encoding is
specific to this smoke runner, not a general canonical workflow digest.

The previous-findings stage plans from a trusted complete synthetic diff, agent
scopes and finding set. Its context-transform node is a stage marker: it does not
perform text truncation. The re-review stage invokes injected synthetic specialist
handlers for overlapping paths and, separately, verifier handlers for every open
finding, including those outside the diff. Each request and response must identify
the new head and the requested agent or finding. Closed findings are omitted.
Handlers run sequentially; an exception, mismatched identity or stale response
fails the stage and prevents finish. Verification results are returned only after
all requested verifications succeed. Completion means the smoke graph ran, not
that findings are resolved or a review is approved.

The tests use clean and changed synthetic fixtures; they do not run the real corpus.
No registration, provider, persistence, publication, retries, budget or timeout
enforcement is implemented. The fixture limits and identities are illustrative.
The caller is responsible for trusted inputs and handler behavior. A production
integration must authenticate scope, bind immutable definitions and heads,
enforce mandatory disciplines and policy (including [ADR 0001](../adr/0001-launch-market.md)),
coordinate durable execution and revalidate before publication. The original
specification remains unavailable, so section-by-section parity is unverified.
