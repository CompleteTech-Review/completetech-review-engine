# Tool result cache

The offline `ToolResultStore` interface and `MemoryToolResultStore` hold successful
raw result bytes by tenant, tool, exact version, validated configuration SHA-256
and input blob SHA-256. `getOrExecuteToolResult` checks the store before invoking
an injected executor. The caller must authenticate and authorize the tenant,
select the tool and version from trusted declarations, and compute both digests
from the validated effective configuration and exact input. Syntax checks do not
establish that authority. A cached output is appropriate only when those inputs
fully determine the result; other execution dependencies must be included in the
validated configuration or caching must be bypassed. The cache is not an access
control boundary for untrusted callers.

The caller supplies a nonnegative safe integer budget in output bytes. Empty and
oversized results are refused without evicting existing entries; failed and thrown
executions are not stored. The budget charges exactly the bytes in the supplied
`Uint8Array` view, including for `Buffer` slices with nonzero offsets. Insertion
copies that view's underlying byte range directly and does not consume a custom
iterator. The detached copy is validated before replacement or eviction, so an
oversized refusal leaves the existing entries and their LRU order intact. Accepted
data is copied on insertion and retrieval, so later changes to the caller's backing
array cannot change retained bytes.
At capacity, least recently used entries are removed in access order, with the
oldest first. Replacement refreshes recency and does not count as an eviction.
Each lookup records a hit or miss and each capacity eviction is attributed to the
evicted tool. `metrics(toolId)` returns an aggregate snapshot without raw evidence,
tenant IDs or digests; hit rate can be computed from hits and misses. Metrics and
keys have overhead outside the output-byte budget, and counters grow with distinct
trusted tool IDs; callers must bound the tool catalog and cache lifetime. Counts
are process-local and reset with the instance.

Trusted offboarding code can call `removeTenant(tenantId)` on
`MemoryToolResultStore`. It synchronously removes every retained key for that tenant,
returns only aggregate entry and byte counts, and permanently refuses subsequent
lookups and writes for that tenant in that store instance. Removal does not count as
capacity eviction and leaves other tenants' LRU order intact. This protection is
process-local: each worker/cache instance must receive the removal, and a restart
creates a fresh store without its removed-tenant marker. The caller must prevent the
tenant from reaching a new cache instance or restore offboarding state before serving
requests. This operation does not delete external caches or protected database
history.

Operations on the in-memory store are synchronous within one JavaScript isolate.
Concurrent misses may run the tool more than once; each successful completion may
replace the entry. No in-flight work, executor allocations, caller copies or total
process memory are bounded by the byte budget. Executors must enforce their own
output limits. Determinism requires equivalent results for concurrent executions.
The runner boundary has an offline test adapter that uses the cache for
`runToolPackReport` execution output and still invokes ingestion for every run.
Its synthetic report contains a relative path, so the raw report bytes are
reusable: repository location, binding, expiry, changed-file selection and
artifact identity are supplied to the runner or ingestion separately for each
run. The fixture independently supplies trusted configuration and blob digests
and verifies hits, dimension changes, per-tool eviction counters and retry after
failed execution.

This adapter is test-only. Production runner wiring, trusted digest derivation,
and whether a real sandboxed tool's output is fully determined by the version,
validated configuration and input blob remain unverified. Durability and a
production metrics exporter also remain future work. The module is an internal
seam and is not yet exported from the package entry point.
