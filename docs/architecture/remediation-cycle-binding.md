# Remediation cycle binding

`executeRemediationCycles` previously created a single mutable key object
(`{ runId, nodeId }`) and passed it to both `store.withLock` and `store.list`,
then reused its properties during history validation, verification and
`store.append`. A store that mutated or reused that object could silently change
which run or node the executor listed, verified or recorded under.

The executor now:

- Captures `runId`, `verificationCap` and `signal` once at entry, parses the
  workflow node, and holds the validated `runId`, `nodeId` and original
  cancellation `signal` privately across all async callbacks.
- Passes independent `{ runId, nodeId }` key copies to `store.withLock` and
  `store.list`, never reusing those objects after handing them to the store.
- Snapshots each verification result and each replayed history record once into
  an owned `{ outcome, evidenceRefs }` copy, rejecting non-objects, invalid
  outcomes, non-array or sparse `evidenceRefs`, and blank or non-string
  evidence references.
- Validates `dependsOn` element-by-element without re-reading elements, tracks
  the last validated history outcome instead of re-reading `history.at(-1)`, and
  reads `history.length` once.
- Passes the privately captured `runId`, `nodeId`, `signal`, and cloned node
  fields to `verify` and `store.append`.

Existing cancellation semantics (stop before further work when the original
signal aborts while still returning a failure after committing the completed
cycle) and commit recovery semantics (an appended record is the commit point;
replay continues from the next cycle or returns resolved/incomplete without
repeating completed work) remain unchanged.

`apps/worker/test/remediation-cycle-binding.test.ts` covers stores that mutate
or reuse supplied keys while awaiting `list`, verifiers whose outcome or
evidence references change between reads, replayed records whose getters flip
after validation, replacement of `input.signal` after start, cap enforcement,
replay after resolution and commit recovery after a lost append acknowledgement.

This change hardens the in-process executor boundary only. It does not provide
cross-worker locking, a durable transactional store, authorization, or owner
decisions on which automated verification operation may repeat and its spend or
run-level verification caps.
