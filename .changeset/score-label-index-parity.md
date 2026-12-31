---
'@ctr/evaluation': patch
---

Reuse validated expected-label identities for one-to-one consumption in
`scoreEvaluationCase` instead of expanding and linearly scanning unmatched
expected indexes per finding, preserving all exact-match counts, errors and
digests.
