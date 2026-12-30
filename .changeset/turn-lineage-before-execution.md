---
'@ctr/review': minor
---

Add an internal `withTurnLineageBeforeExecution` wrapper for `SyntheticTurnExecutor`
that records exact UTF-8 turn context bytes using the derived context lineage contract
and verifies the returned child identity and SHA-256 digest before execution, keeping
`@ctr/review` independent of database internals and preserving existing callers.
