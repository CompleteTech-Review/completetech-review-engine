---
'@ctr/core': minor
'@ctr/db': minor
---

Add lifecycle epochs so a resolved or rejected finding can be reopened. Events carry an
epoch, the lifecycle preserves previous epochs, migration 0014 scopes the detected-event
uniqueness to each epoch, and the trigger allows a reopen to start the next epoch while
keeping normal transitions in the current one.
