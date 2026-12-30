# Isolated review handoffs

The worker adapter gives each model turn an encoded context assembled from the
shared pull request context and, for a continued turn, the transcript of its one
declared predecessor. A fresh turn receives the shared base without transcripts or
outputs from any dependency. Concurrent fresh siblings therefore do not acquire
one another's history through the in-memory material store.

`apps/worker/test/isolated-review-handoffs.test.ts` exercises a pinned graph with
two concurrently ready fresh turns using deferred synthetic executors and a base
created by the real shared-context builder. It resolves the siblings in both
orders, inspects the encoded requests and separately saved outputs, and checks
that tenant, run and head binding remain the same for both siblings and the
continued successor. The successor names `fresh` as its dependency, so its
encoded transcript contains `fresh`'s unique completion marker and excludes the
sibling marker in either completion order.

The test also verifies that a failed predecessor leaves its successor unready,
and that a stored transcript exceeding the successor's byte budget fails before
the synthetic executor is called. These results demonstrate isolation and
fail-closed behavior inside one dispatcher instance. They do not establish
authorization or atomic persistence across worker processes; callers still own
those boundaries as described in [offline model node dispatch](model-node-dispatch.md).
Provider access, schema, persistence and public presets are unchanged.
