---
'@ctr/evidence': minor
'@ctr/db': minor
---

Add a bounded SARIF evidence ingestion and signed-download operator runtime with
KMS-wrapped authenticated encryption, immutable conditional S3 objects, and
tenant/run/head-scoped pending-to-ready metadata. Preserve pending state after an
uncertain upload and verify stored ciphertext before reporting readiness.
