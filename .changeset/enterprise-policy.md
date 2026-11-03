---
'@ctr/core': minor
'@ctr/review': minor
---

Add a tighten-only enterprise policy contract and OPA REST evaluator. Custom rules can
only deny a base allow, failures and malformed responses fail closed, the evaluation is
recorded on the decision, and the review adapter records counters plus structured
`enterprise.policy.evaluated` logs.
