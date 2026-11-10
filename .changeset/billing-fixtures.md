---
'@ctr/db': minor
---

Add a repeatable billing fixture loader for development and CI. It loads synthetic paid, free, trial, pending-change and cancelled tenants: disabled-channel billing accounts, effective-dated subscriptions and entitlements, and usage-ledger reservations, events and settlements. Plan prices are zero placeholders, and the data is test data, not approved pricing. Each load is all-or-nothing, re-runs change nothing, concurrent runs converge, and it refuses to overwrite nonfixture data. It runs only against loopback databases. `pnpm seed` and CI both use the same loader. The existing runtime does not consume these entitlements yet.
