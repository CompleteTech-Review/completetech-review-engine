# Tenant tool cache erasure

The tool result cache is an in-memory optimization. After the trusted offboarding
workflow has stopped new work for a tenant, invoke
`MemoryToolResultStore.removeTenant(tenantId)` on every live cache instance before
that instance can serve more work for the tenant. The method synchronously erases
all cached tool/configuration/input combinations, disables subsequent cache reads and
writes for that tenant for the lifetime of that store, and returns aggregate
`entriesRemoved` and `bytesRemoved` counts. These counts contain no tenant ID, digest,
or cache key. Capacity eviction metrics are unchanged by offboarding.

The marker and data are process-local. A restart creates an empty cache and loses the
disabled-tenant marker; deployment startup must restore offboarding state or ensure
the caller continues to block that tenant before enabling the cache. If a tenant can
be served by multiple processes, removal must reach every process. This procedure
covers only this in-memory store. It does not erase external caches, logs, object
storage, or protected database history, and it does not define or change authorization
policy.
