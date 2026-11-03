---
'@ctr/review': patch
---

Harden the consolidated review composer: partition findings by occurrence so duplicate
IDs are counted exactly once, state the completion in the check summary, key dry-run
artifacts by `reviewKey`, remove the duplicate count line from the review body, and route
the CLI through `composeConsolidatedReview`.
