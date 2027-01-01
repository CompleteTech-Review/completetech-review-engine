---
'@ctr/review': patch
---

Capture the original dense `observations` membership in
`projectPostedFingerprintHistory` before reading individual receipt fields, so
mutations during capture cannot drop a later confirmed or ambiguous receipt, swap a
later member, inject an appended row, or hide a conflicting duplicate.
