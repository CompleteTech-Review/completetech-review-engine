# Tenant credential resolution

`RegistryRuntime` keeps the mounted credential resolver for existing managed deployments. Deployments can opt in to `resolveTenantCredential`, which receives the authorized tenant ID, exact connection ID and version, vault reference, and operation signal. The tenant resolver is exclusive when configured: errors, missing credentials, and ownership mismatches fail closed and never retry through the mounted resolver.

Use `tenantCredentialResolver` to wrap a trusted vault adapter. Its `resolveOwnedConnection` implementation must verify that the pinned connection belongs to the supplied tenant before resolving the exact reference. A reference string alone is not an ownership boundary; two tenants may use the same string. The runtime reloads and reauthorizes the model and connection after lookup and before creating an adapter. This catches changed versions, disablement, and revocation during the lookup. The existing invocation and probe paths retain their authorization, deadline, cancellation, and sanitized error behavior.

The vault and provider are injected interfaces. Unit tests use synthetic lookups and adapters only; this feature does not contact a real vault or provider.
