# Repository name reassignment

The owned PostgreSQL test `packages/db/test/repository-name-reassignment.test.ts`
uses the installation lifecycle fixture to verify repository identity when a
numeric GitHub repository ID changes while its full name is reused. It first
captures the original repository and a retained sibling, then reconciles an
authoritative observation containing the replacement ID under the same name and
the same sibling.

The test checks that reconciliation retires the old repository row without
changing its internal ID, creates a distinct row for the replacement numeric ID,
and binds the reused name only to that replacement. Snapshot admission rejects
crossed old and new identities. Execution rejects the old verified capture
before invoking its callback, while a freshly admitted replacement capture and
the retained sibling can execute. Replaying the original delivery returns its
original receipt and leaves the new scope, revision and receipt count unchanged.

Run the owned PostgreSQL fixture with:

```sh
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db exec vitest run test/repository-name-reassignment.test.ts --maxWorkers=1
```

The test starts its own disposable PostgreSQL cluster using the existing
`CTR_FIXTURE_TESTS` flag. Lifecycle reconciliation runs through the restricted
installation control login; snapshot admission and execution use the fixture's
restricted tenant service login. It seeds observations directly and makes no
GitHub requests. This proves database reconciliation, admission, execution and
delivery replay behavior for the fixture. It does not prove automatic event
delivery, live GitHub identity changes, other installations' reconciliation,
production role provisioning, or cancellation of work already running.

Before this test, the lifecycle migration already retired an obsolete name and
kept the historical repository row, and the removed-repository review-gates test
already covered admission and execution after a binding removal. This test adds
the same-name, different-numeric-ID transition and its replay behavior. No
production code changes are required for these criteria.
