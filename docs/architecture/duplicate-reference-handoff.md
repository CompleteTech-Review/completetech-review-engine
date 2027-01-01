# Duplicate outbox reference and review handoff

`apps/worker/test/duplicate-reference-handoff.test.ts` joins the outbox sender
and queue consumer through local ports. The in-memory outbox store allows the
first successful send to be retained by the queue, then loses its confirmation
and keeps the delivery claim unconfirmed. After controlled lease expiry, a new
`OutboxDispatcher` sends the same reference again and confirms the claim. Each
successful send remains a separate queue message with its own receipt.

The test runs both duplicate receipt orders. The first duplicate is received
while ingress confirmation is pending, so the consumer changes that receipt's
visibility and does not acknowledge it. An unrelated draft reference is then
handled. After ingress becomes ready, the other duplicate creates and confirms
the workflow handoff; the deferred copy is later received with a fresh receipt
and observes the same started handoff. Both copies resolve to the same workflow
ID and input digest, while admission and Temporal start each happen once; the
second receipt confirms the already started identity. Acknowledgements are recorded separately for the
unrelated message and each duplicate receipt, only after their respective
dispositions are committed.

This proves deterministic coordination across the outbox and worker ports with
shared in-memory state and controlled time. It does not prove database
transaction durability or lease fencing, broker persistence or receipt rules,
process or host restart recovery, deployed Temporal behavior, concurrent
database isolation, or successful review execution. Those require evidence from
the real store, broker, Temporal service, and deployment.
