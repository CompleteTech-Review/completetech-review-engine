---
'@ctr/worker': patch
---

Add a binding bridge that adapts `DeliveryStatusSink` to a tenant-scoped recording port using an injected trusted resolver, rechecking identity fields and forwarding a copied bounded status projection without inferring webhook GUIDs from REST IDs.
