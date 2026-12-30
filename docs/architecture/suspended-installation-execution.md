# Suspended installation execution proof

`packages/db/test/suspended-installation-execution.test.ts` uses the owned disposable
PostgreSQL lifecycle fixture, the lifecycle control operation and the production
`openReviewExecutionStore`. It admits a verified Review capture while its installation
is active, then commits suspension using the same lifecycle operation used for
reconciliation. Execution with that already admitted capture is rejected before its
callback runs and creates no execution evidence or usage event. An active capture
with a real usage reservation completes as a control. The fixture also retains a
Planner binding on the same repository; suspension removes the Review binding without
archiving the repository or authorizing the suspended Review App.

The test replays the suspension delivery and checks that lifecycle state and receipt
counts remain stable. These are offline PostgreSQL fixture results only. They do not
demonstrate a live GitHub delivery, production database grants, deployment behavior,
or cancellation of a review that started before suspension. The owned fixture is
enabled with `CTR_FIXTURE_TESTS=1` or `DB_TESTS_REQUIRED=1` and needs the PostgreSQL
binaries available to its disposable cluster.
