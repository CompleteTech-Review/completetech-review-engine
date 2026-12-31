# Suspension before execution claim

`packages/db/test/suspension-before-execution-claim.test.ts` reuses the owned
PostgreSQL installation lifecycle fixture, admits a verified capture while its
installation is active, and creates its funded usage reservation. The test holds a
snapshot advisory lock until the production execution store is observed waiting on
that lock, before it acquires the installation lock. It then commits suspension
before releasing the waiting worker.

After the worker resumes, its transaction observes the suspended installation and
refuses to claim the run. The execution callback never runs, no execution evidence
is written, and a second worker attempt during suspension is refused as well. The
test then resumes the installation and replays the original suspension delivery;
the active binding remains present and the revision does not advance.

This proves the transaction ordering for an already bound installation: execution
revalidates the active installation after waiting, so a suspension committed before
the execution claim blocks queued work. It does not define initial routing or grants,
and it does not cancel work whose execution claim committed before suspension. The
owned fixture test runs with `CTR_FIXTURE_TESTS=1` or `DB_TESTS_REQUIRED=1`; it needs
the PostgreSQL binaries used by the disposable fixture. No live GitHub delivery or
production database behavior is exercised.
