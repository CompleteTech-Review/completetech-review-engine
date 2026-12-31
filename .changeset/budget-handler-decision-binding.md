---
'@ctr/worker': patch
---

Bind `createBudgetNodeHandler` to a creation-time snapshot of its run and node identifiers, cost limit, parsed spend gate, and copied pending roster so later mutations to caller options cannot alter dispatch decisions while preserving deferred validation failures and per-dispatch dependency isolation.
