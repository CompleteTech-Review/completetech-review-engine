---
'@ctr/worker': patch
---

Keep each open-PR recovery attempt on the same lookup and admission methods with their original receiver, so replacing a method during lookup cannot redirect the pending head.
