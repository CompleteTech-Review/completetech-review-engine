# Remediation operation continuity

`executeRemediationCycles` previously read `operations.store` again for `list`
and `append` after entering `withLock`, and read `operations.verify` again on
each iteration. If a caller swapped `operations.store`, replaced a store method
while verification was waiting, or replaced `operations.verify` between cycles,
a single execution could read from or append to a store or callback other than
the one that owned the lock.

The executor now captures `store`, `store.withLock`, `store.list`,
`store.append`, and `operations.verify` once before any asynchronous work and
invokes them with their original receivers (`store` for lock, list and append;
`operations` for verify).

- Every `list` and `append` within an execution stays on the initial store
  under the initial lock.
- Verification stays on the initial `verify` callback across all cycles in that
  execution.
- Fresh calls to `executeRemediationCycles` read `operations` anew and can
  select replacement ports.
- History validation, cancellation, verification cap enforcement, and the
  public interface are unchanged.

`apps/worker/test/remediation-operation-continuity.test.ts` covers swapping
`operations.store` during lock acquisition, replacing `store.append` and
`store.list` while verification waits, replacing `operations.verify` between
unresolved cycles, rejecting invalid prefixes from the initial store, cap
enforcement, cancellation semantics, and subsequent invocations selecting
replacement ports.

This change hardens the in-process executor boundary only. It does not provide
cross-worker locking, a durable transactional store, authorization, or owner
decisions on which automated verification operation may repeat and its spend or
run-level verification caps.
