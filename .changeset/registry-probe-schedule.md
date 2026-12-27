---
'@ctr/model-registry': minor
'@ctr/provider-runtime': minor
'@ctr/core': minor
'@ctr/db': minor
---

Add an opt-in process-local schedule for explicitly configured registry health probes.
Probe callers can wait for registry transactions, discarded database clients, adapter calls and transport cleanup independently of the deadline-bound result.
Tracked checkouts wait for their own authentication and password file closure without extending the result deadline. Built-in provider completion promises keep cleanup diagnostics private.
The schedule enforces the 128-target limit before reading entries and runs the same snapshot of options and tenant model versions.
Ordinary tenant transactions still work with transports that expose only a pool. Tracked transactions require client setup events.
