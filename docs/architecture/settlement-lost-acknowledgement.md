# Settlement after a lost acknowledgement

`apps/worker/test/settlement-lost-acknowledgement.test.ts` exercises
`createSupersessionSettlement` with deferred model work and an in-memory reservation
journal. Supersession requests cancellation and waits for the registered model call to
finish before verification or settlement. The adapter verifier must then confirm the
same tenant, repository, pull request, run and head, a cancelled stale run, and complete
usage. A verification that reports incomplete usage remains pending and does not call
the settlement adapter.

The fixture commits one reservation release to its journal and then throws as if its
acknowledgement were lost. The coordinator reports pending because it cannot infer the
commit from the error. After usage is complete, a retry calls the adapter again and
receives an `already_closed` receipt with the existing settlement ID. Concurrent
retries on one coordinator share the attempt. A newly created coordinator has no
cached result and asks the adapter again; the journal's durable idempotency key makes
that call return the existing receipt without a second ledger effect.

The fixture keys its journal by tenant, run and head, and also exercises another head
and another tenant with similar run and repository identifiers. This demonstrates the
fixture's scope isolation and receipt behavior. In production, durable uniqueness,
transactional settlement, lock ordering, and the meaning of `already_closed` belong to
the injected settlement adapter and its backing ledger. The worker only validates the
receipt and coalesces work inside one process. The injected verifier owns authoritative
identity, stale status, cancellation outcome, and usage completeness checks on every
attempt.

This is offline evidence using an in-memory adapter. It does not prove the production
database adapter's transaction behavior, process coordination, provider cancellation,
or recovery scheduling. No payments, schema changes, migrations, or live provider calls
are part of this test.
