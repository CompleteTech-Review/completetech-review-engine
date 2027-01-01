# Upload quota partition rehearsal

The owned PostgreSQL API fixture verifies that the rolling upload allowance is
partitioned by installation. Run it with:

```bash
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/api exec vitest run test/evidence-upload.pg.test.ts --maxWorkers=1
```

The test starts a disposable PostgreSQL instance, seeds two independent tenants,
repositories, review-app installations and synthetic upload approvals, and signs
requests with a local test key. Both composed Fastify APIs use admission stores
connected to the same database. No GitHub enrollment, hosted keys or live
approvals are involved.

The first installation uses two admissions before the burst, leaving 58 of its
60-per-minute allowance. The fixture interleaves those 58 successful uploads
with 60 successful uploads from the second installation. The next upload to the
first installation receives `429`, while the second installation still accepts
another upload. PostgreSQL receipt counts are checked separately by installation
(`60` and `61`). The exhausted request adds no receipt, metadata row or object.

Existing signed head binding, replay, revoked-approval and suspended-installation
assertions remain in the same API rehearsal. The fixture demonstrates the
database quota partition under this disposable setup; it does not change rate
policy, enrollment or migrations, and does not establish production enrollment
or live-storage behavior.
