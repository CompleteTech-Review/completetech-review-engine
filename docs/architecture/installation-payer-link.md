# Installation to payer linking

`linkInstallationToPayer` is an offline orchestration boundary for linking one
GitHub installation to one payer. It requires a trusted, current installer
authorization whose actor, account and installation match the requested scope.
It checks that authorization before evidence reads and again immediately before
persistence, because permission can be revoked while subscription evidence is
being collected. Payer authority must be independently verified for the same
account and payer. Redirect parameters, client supplied claims and an OAuth
callback alone are not authority.

The subscription snapshot must be normalized, complete, fresh and consistent
across all tenants and relevant history. The module adds the proposed assignment
to the snapshot and calls `assessSubscriptionOwnership`; incomplete history and
contradictory payer, account or tenant claims are quarantined. Identical claims
are replay. The persistence port must atomically enforce one installation
association, return `matching` for an identical retry, and return `conflict` for
a reassignment or concurrent contradictory write. Conflicts require
reconciliation; they must not change billing or entitlements.

Upstream adapters must authenticate the installer and refresh the current
installation permission snapshot, verify payer authority from the billing
provider, and obtain a complete cross-tenant subscription history. Persistence
must use a transaction or equivalent compare-and-set constraint that prevents
two competing links from both succeeding. If a provider observation cannot
prove freshness, completeness, identity or authority, the adapter must fail
closed. The module returns only a proposal scoped to the requested tenant,
account and installation, or a bounded refusal/quarantine reason; it does not
return claims from other tenants.

This module does not implement OAuth, provider integrations, durable
reconciliation, entitlement grants or live atomic storage. Synthetic tests
exercise the decision boundary only. Production upstream verification,
transactional persistence and reconciliation remain integration obligations.
