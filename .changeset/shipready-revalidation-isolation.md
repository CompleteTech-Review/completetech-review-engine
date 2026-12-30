---
'@ctr/review': patch
---

Return an independent `{ status: 'unknown', checks: [] }` result for each failed observation in `assessRequiredChecksWithHeadRevalidation`, and guard `isValidBinding` against non-object and `null` inputs so invalid initial bindings fail closed before any reader starts.
