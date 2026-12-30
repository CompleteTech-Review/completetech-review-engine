---
'@ctr/evidence': patch
---

Add an internal offline Helm workload environment reference check that resolves ConfigMap and Secret envFrom and key references by kind, namespace and name using metadata only.
