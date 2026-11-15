---
'@ctr/api': minor
'@ctr/db': minor
---

Connect GitHub App user OAuth with state and PKCE to encrypted, tenant-bound sessions and the audited API authorization boundary. A narrowly configured session credential reads current membership, rotates sessions on local grant changes, checks live GitHub identity/repository access, and serves bounded repository review metadata without granting review-command authority.

Add inactivity/absolute expiry, single-use callback state, CSRF-protected logout and explicit review-read/session audit actions. Configuration requires a private mounted identity bundle and separate audit credentials; there is no migration-pool fallback. Live registered OAuth/deployment, the complete dashboard permission snapshot and other sensitive command policies remain tracked separately.
