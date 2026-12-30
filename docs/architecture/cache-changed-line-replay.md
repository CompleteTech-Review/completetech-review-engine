# Cached report bytes and changed-line evidence

The cached pack executor stores only a successful, bounded report byte sequence,
keyed by tenant, tool ID, exact tool version, trusted configuration digest and
admitted snapshot blob digest. Run IDs, heads, artifact IDs, snapshot IDs and
changed-line ranges are deliberately outside that key. A cache hit therefore
reuses producer output for identical keyed inputs, while `runToolPackReport`
still builds a receipt and ingestion request from the current invocation.

For ESLint JSON, ingestion normalizes the reused bytes against the current run's
changed files. The diagnostic and its reported location can stay identical while
its attribution changes from `changed_file` to `changed_line` when the admitted
line range changes. Each ingestion receives that invocation's binding, expiry,
tool version pin, snapshot receipt and trusted executed provenance. A different
tool version creates a different cache key and executes the tool again.

This is a distinction between cached producer bytes and per-run evidence. It does
not establish a production cache policy, authorize the digest resolver, prove a
real tool execution, or change sandbox configuration. Those remain responsibilities
of the trusted caller and executor.
