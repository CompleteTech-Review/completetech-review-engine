# Recorded evaluation lease reclaim coverage

The opt-in owned PostgreSQL integration test in
`packages/evaluation/test/recorded-run.integration.test.ts` now covers recovery
after a claimed recorded run cannot finish. It first verifies that another
attempt is busy while the original lease is live. The owned fixture's admin
connection reads the remaining lease time and waits for it to expire naturally;
the same recording then reclaims the run and completes under the next fencing
epoch.

The test checks that the prior epoch is rejected, exactly one stored result
exists for each corpus case, and a later replay returns the completed run's
evidence digest. It also reads the run through an unrelated tenant and checks
that the terminal row's status, epoch, outcome, digest and completion time did
not change.

This is offline coverage against a disposable PostgreSQL instance and the real
evaluation store. It does not test a remote database, production clock
behavior, migrations, provider execution, or recovery across separate
processes. The existing `CTR_FIXTURE_TESTS` and `DB_TESTS_REQUIRED` opt-in
flags and fixture cleanup remain in place.
