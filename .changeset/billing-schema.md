---
'@ctr/db': minor
---

Add billing accounts, authoritative billing channels, the plan catalog,
subscriptions and effective-dated entitlements. A deferred constraint enforces
exactly one open authoritative channel per tenant, and an exclusion constraint stops
overlapping entitlements for the same key.
