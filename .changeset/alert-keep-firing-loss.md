---
'@ctr/evidence': patch
---

Add an internal bounded offline comparison for shortened or removed Prometheus `keep_firing_for` intervals on retained alerts.
Report incomplete observations consistently when duplicate declarations also conflict, regardless of input order.
