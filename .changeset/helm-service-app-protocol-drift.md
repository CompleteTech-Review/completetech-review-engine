---
'@ctr/evidence': patch
---

Add an offline bounded Helm Service comparator (`helm-service-app-protocol-drift`) that reports removed and replaced `appProtocol` hints separately when effective transport `protocol` and `targetPort` stay stable, with deterministic diagnostics for duplicate identities and incomplete renders under the `static_tool` evidence ceiling.
