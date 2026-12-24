---
'@ctr/db': patch
'@ctr/api': patch
---

Refresh the signed-in user's repository permissions at login and on demand. Restrict review reads to a current five-minute snapshot of accessible repositories on active tenant installations. Apply migration 0068 and the documented identity role changes before starting the updated service.
