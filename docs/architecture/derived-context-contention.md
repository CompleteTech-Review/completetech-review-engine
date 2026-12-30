# Derived context write contention

The disposable PostgreSQL contention test exercises the existing derived context
lineage writer with two simultaneous requests for the same identity. Identical
retries converge on one immutable row. When requests share an ID but provide
different valid parents and encoded bytes, one request wins and the other is
rejected; a fresh readback reader verifies the winner's parent and byte digest
and rejects the losing combination. The test also confirms that contention does
not add extra rows or alter the root snapshot.

The test uses the repository's owned disposable PostgreSQL fixture and bounded
test execution, with a shared start gate rather than timing sleeps. Run it with
`CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db exec vitest run
test/derived-context-contention.pg.test.ts`.

This verifies database behavior against the disposable local PostgreSQL fixture.
It does not establish behavior against hosted PostgreSQL, wire the writer into
production workers, add migrations, or persist encoded context in plaintext.
Those runtime and deployment paths remain unverified.
