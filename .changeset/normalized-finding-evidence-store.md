---
'@ctr/db': minor
---

Add a bounded transaction-composable normalized finding and evidence adapter that requires explicit observations and an existing tenant/run/snapshot/agent binding. Preserve complete batch identity on retries; producer provisioning and execution-store integration remain separate prerequisites.

Expose exact retained-batch verification that never recreates absent rows during receipt replay.

Write each batch with one set-based insert per table, reject new batches for sealed or non-running runs (read-only replay stays allowed), and return receipts in caller input order.

Compare retained projections inside PostgreSQL so arbitrary-precision JSONB evidence numbers cannot be rounded into a falsely identical replay by the Node JSON parser.
