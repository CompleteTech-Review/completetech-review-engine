---
'@ctr/review': patch
---

Capture the bound history request before its asynchronous fixture read so caller mutations cannot change scope, head or required-agent validation.
