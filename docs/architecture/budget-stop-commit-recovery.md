# Budget stop commit recovery

The serial workflow runner commits each node's terminal result together with its
output. If a commit acknowledgement is unknown, it reads the authoritative pinned
snapshot and stops without invoking another node. When the budget node's denied
result was committed, a later replay sees that node as completed and reuses its
stored output. It does not call the budget handler again or replace the saved gate
with a newer observation.

The recovery test runs the real `createBudgetNodeHandler` against a pinned graph
and an in-memory compare-and-commit store. It compares the read-back ledger and
outputs with an uninterrupted replay. The stored result retains completed findings,
marks pending optional work `stopped_budget`, and leaves pending required work
`waiting`. When only optional work remains, the projection's completeness can be
`complete`; the outcome remains `budget_stopped`.

A successful node execution means its result was durably recorded. It does not mean
the review was approved. The denied gate becomes an exhausted budget for the
existing decision policy, which yields an incomplete decision even in the
optional-only case. The workflow state remains incomplete, and the mapped review
event remains `COMMENT`; `fail_open` can make the check conclusion succeed for
optional-only work, but it cannot turn that event into `APPROVE`.

This coverage uses synthetic headroom and an in-memory store. It does not reserve
or spend funds, schedule work, or change production storage. Atomic spend claims
and production cap enforcement remain separate concerns.
