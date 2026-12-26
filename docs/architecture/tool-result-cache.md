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
executions are not stored. Accepted data is copied on insertion and retrieval.
At capacity, least recently used entries are removed in access order, with the
oldest first. Replacement refreshes recency and does not count as an eviction.
Each lookup records a hit or miss and each capacity eviction is attributed to the
evicted tool. `metrics(toolId)` returns an aggregate snapshot without raw evidence,
tenant IDs or digests; hit rate can be computed from hits and misses. Metrics and
keys have overhead outside the output-byte budget, and counters grow with distinct
trusted tool IDs; callers must bound the tool catalog and cache lifetime. Counts
are process-local and reset with the instance.

Operations on the in-memory store are synchronous within one JavaScript isolate.
Concurrent misses may run the tool more than once; each successful completion may
replace the entry. No in-flight work, executor allocations, caller copies or total
process memory are bounded by the byte budget. Executors must enforce their own
output limits. Determinism requires equivalent results for concurrent executions.
Durability, runner integration, a production metrics exporter, and live sandbox
verification remain future work. The module is an internal seam and is not yet
exported from the package entry point.
