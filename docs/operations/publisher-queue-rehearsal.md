# Local publisher queue rehearsal

This opt-in rehearsal demonstrates three distinct Temporal task queues in one
local namespace: orchestration, agent review, and dry publication. It does not
change `queued-mock-v1`, the durable handoff, or the default worker startup.

The orchestration worker registers only `publisherReferenceWorkflow`. The agent
worker registers only the review activity, and the publisher worker registers
only the dry publisher activity. Queue names are validated as bounded labels and
must be pairwise distinct before a connection is opened.

The workflow passes a persisted run ID, repository, pull request number, head
SHA, and the two activity queue names through Temporal history. The review
activity runs first. Publication runs only after a completed review whose head
matches the requested head. A review that fails, remains incomplete, or returns
another head skips publication. A publisher activity failure is returned as a
separate `publication: failed` result while preserving the completed review.

The publisher activity resolves its dry payload through the injected local
reader using those bounded references. It then invokes the existing dry
publisher handler, including its COMMENT-only policy, direct source, repository,
pull request, and SHA checks. The payload and review text are not workflow
inputs or outputs.

Use the exported `runPublisherReferenceWorkers` only from an explicit local
rehearsal harness. Provide the local namespace, three queue names, a review
activity, a reader backed by local persisted rehearsal data, and a
`MockReviewPublisher` (or equivalent local adapter). Worker startup is
sequential; if a later worker fails to start, already started workers are shut
down and the shared connection is closed.

This is SDK-double coverage and a local composition seam. It does not provision
Temporal Cloud, apply Terraform, or exercise a live publisher. Namespace and
deployment decisions remain governed by [ADR 0009](../adr/0009-temporal-deployment.md).
