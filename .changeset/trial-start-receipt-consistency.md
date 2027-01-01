---
'@ctr/core': patch
---

Bind replayed trial starts in `startTrialOnce` to the `requestId` returned by `findRequest`, snapshot verified trial history before the asynchronous request lookup, and snapshot the returned start record before validating it against the request and captured history.
