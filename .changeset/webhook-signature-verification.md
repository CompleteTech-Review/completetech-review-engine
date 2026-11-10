---
'@ctr/api': minor
'@ctr/config': minor
---

Verify GitHub `X-Hub-Signature-256` on review and planner webhook deliveries. The HMAC-SHA-256 is computed over the exact raw body and compared in constant time against every configured secret for that app. A missing, malformed, duplicated or wrong signature answers `401` with a fixed body. A valid signature still answers `503`; nothing is accepted, stored or acknowledged yet.

Each app's POST route is rate-limited per client before the body is read: 60 requests a minute per app and client address, in process memory. A limited request answers `429` with a fixed body and does not read or hash the body. This limit is per process, not distributed. GitHub sends deliveries and redeliveries from shared published sender addresses, so the limit is not a per-installation allowance, and a `429` refuses a delivery that GitHub does not redeliver automatically. Sizing it against expected peak is a precondition for the success path in #292.

Configuration adds `GITHUB_WEBHOOK_SECRET_PREVIOUS`, `GITHUB_PLANNER_WEBHOOK_SECRET` and `GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS`. Each secret is at least 16 characters and is redacted. A previous secret requires its current secret. The planner never uses the review secrets. See `docs/architecture/webhook-signatures.md` for rotation.
