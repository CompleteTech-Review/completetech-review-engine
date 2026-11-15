# Workflow handoff persistence

This source-preparation slice provides tenant-scoped retained handoff state and metadata-only queue-reference routing. It has no queue consumer or Temporal worker. It is derived from PR #1098 by Timothy Wayne Gregg (CompleteDotTech), commits `7773573981900a52ad13c338b76f8b5571b4004d` and `96c45b23406f8cbcbf702dbcab4eb21c98d18eb1`; that PR remains open. Issues #438 and #341 remain open.

The single `@ctr/queue` handoff contract supplies canonical workflow input and digest. A trusted tenant and separately checked metadata-only role route references; retained signed bytes and current installation and repository authority select review work. Prepared state is persisted before the first attempt; a started state pins the Temporal run. A prepared handoff may be cancelled before any attempt, but an uncertain attempt is not evidence that a workflow did not start or a basis for releasing a reservation. Immutable rows and receipts retain identity; the inverse migration refuses to erase retained handoffs.

The remaining queue consumer, Temporal verification, real-service joined execution, and production topology are separate work. Local persistence does not establish infrastructure provisioning, sandbox publication, or completed reviews.
