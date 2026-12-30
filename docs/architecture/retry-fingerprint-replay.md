# Retry decisions and inline fingerprint history

Review write retry decisions and posted inline fingerprint history answer separate
questions. `planReviewRetry` consumes a caller supplied observation for one review
write. An unknown outcome defers without dispatch; confirmed absence defers until
its `Retry-After` deadline. Neither observation confirms that any inline comment
was posted, so neither can be used as posted fingerprint history.

After reconciliation, a caller may separately supply a confirmed inline receipt
to `projectPostedFingerprintHistory`. A complete, authorized receipt batch projects
confirmed inline fingerprints only. Identical receipt replay collapses to one
fingerprint, while summary placement is excluded. This projection does not itself
authenticate receipts or establish completeness; those are caller responsibilities.

The focused replay test runs the retry planner against uncertain and absent
observations, then uses a confirmed inline receipt and the behavioral evaluation
diff fixture to plan a later head. Replaying that receipt twice suppresses its
fingerprint exactly once while a distinct eligible finding remains inline. A
confirmed summary receipt is included as a control and does not suppress its
fingerprint. The review write receipt and inline placement receipt remain distinct
facts. These are offline pure-helper guarantees; transport, persistence,
authorization and live publication behavior remain outside this test.
