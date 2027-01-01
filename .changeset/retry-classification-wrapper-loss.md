---
'@ctr/evidence': patch
---

Report leaf errors that lose retries when a wrapper changes the exposed error from retryable to terminal under an unchanged retry list. Include both classifications and the first changed mapping location.
