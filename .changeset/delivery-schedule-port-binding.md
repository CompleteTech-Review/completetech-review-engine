---
'@ctr/worker': patch
---

Bind injected clock, listing reader, status sink, history, claim, alert and metrics methods with their receivers and capture backoff delay settings when `startDeliverySchedule` starts so mid-run caller mutations cannot retarget active or future sweeps or interval teardown.
