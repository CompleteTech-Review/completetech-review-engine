---
'@ctr/worker': patch
---

Add an offline `dry_run` publisher node handler for `WorkflowNodeHandlers` that validates the designated predecessor's publication payload, checks identity and commit SHAs, persists via `MockReviewPublisher` (or an injected equivalent), and returns bounded receipt metadata without copying review text into the ledger.
