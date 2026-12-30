# Offline budget node handler

`createBudgetNodeHandler` adapts the existing budget stop projection to
`dispatchWorkflowNode`. The caller supplies a trusted run identity, a trusted
spend decision bound to that run and the budget node, and the trusted pending
stage roster. Before parsing any dependency evidence, the handler checks that the
dispatched node ID and its exact `maxCostMicrousd` match the trusted decision.

Direct dependency outputs represent completed stages and must contain a dense
`findings` array. Their IDs must occur in the trusted roster. Roster entries not
present among the direct dependencies are pending; duplicate IDs, unlisted
dependencies and malformed findings fail the handler. Completed findings are
preserved in roster order. The result exposes `continue` or `budget_stopped`,
completeness, budget state, findings and each stage's completed, waiting or
stopped-budget status. The exhausted result can flow through the existing agent
decision and workflow-state functions; exhaustion does not produce approval.

This adapter only supports `exhaustion: stop_optional`. `stop_run` remains
unsupported. It trusts its caller to authenticate the run, provide a genuine
spend decision and complete stage roster, and serialize and persist dispatch
atomically. It does not set prices, reserve or enforce distributed caps, post
ledger events, invoke paid work, publish to GitHub or coordinate concurrent
dispatch. The checks are offline and use synthetic evidence.
