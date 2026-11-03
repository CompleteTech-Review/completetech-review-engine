---
'@ctr/db': minor
---

Harden the ledger: freeze reservation identity and financial terms, allow only the
single closure transition, make usage events and settlements append-only, add
overage columns with settle-at-cap accounting, use cross-tenant error codes and
validate settlement currency against the ledger account.
