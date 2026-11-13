---
'@ctr/db': minor
---

Add a repeatable billing fixture loader for development and CI. It loads synthetic paid, free, trial, cancelled and scheduled-downgrade (pending-change) tenants with disabled-channel billing accounts, effective-dated subscriptions and entitlements, and usage-ledger reservations, events and settlements. Plan prices are zero placeholders, and the data is test data, not approved pricing. Each load is all-or-nothing and runs in one read-committed transaction. Re-runs change nothing, and concurrent runs converge. It refuses to overwrite nonfixture configuration data. It accepts runtime ledger activity and checks the owned ledger balances (review units and monetary) against settlements. The CLI runs only against loopback databases and refuses NODE_ENV=production; programmatic callers choose their own Pool and own its targeting. `pnpm seed` and CI both use the same loader. The existing runtime does not consume these entitlements yet.
