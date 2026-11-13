# Owned database verification

Run with the repository's pinned Node and pnpm versions, PostgreSQL 16 binaries
(including `btree_gist`), and Linux `/proc`. Set `CTR_TEST_PG_BINDIR` when those
binaries are not on PATH. The disposable fixture also requires `setpriv`.

```sh
pnpm --filter @ctr/db verify:owned --temp-root /run/user/1000 --archive-dir /var/tmp/ctr-db-evidence
```

Choose an existing, private, writable temporary parent with a short path; PostgreSQL
Unix socket paths have a strict length limit. Preflight reserves the additional
owned root used by the full gate's nested lifecycle tests; the canonical parent
must be at most 32 bytes with the current fixture names and 100-byte safety bound. `/run/user/1000` is an example for a
session owned by UID 1000, not a portable default. The default is the operating
system temporary directory. The archive parent defaults to `.artifacts/db-verification`
in the repository. Neither option accepts a database URL or a shell command.

The launcher creates a private cluster and generated connection credentials. It
ignores inherited database URLs and `PG*` settings, requires database tests, then
runs inventory, the complete database test suite (two workers), catalog verification,
idempotency audit, migrations, and first/repeated billing fixture loads in order.
A required phase failure, timeout, cancellation, missing expected fixture output,
or unconfirmed cleanup makes verification fail. The phase deadline is 15 minutes.
Cancellation during startup disconnects the fixture IPC owner and waits for its
confirmed exit; existing initialization deadlines (including 30 seconds for
`initdb`) remain intact.

Each phase runs in a new session with a live process-group supervisor. On completion,
failure, cancellation, or launcher IPC loss, that supervisor verifies its own
session/group ownership, sends TERM, and escalates to KILL after two seconds while
remaining the group anchor. This contains ordinary descendants of the fixed gate;
commands which intentionally escape the session are outside this contract. No PID
searches or arbitrary process-group targets are used.

`CTR_DB_VERIFICATION_PHASE=1` is an internal launcher-only environment contract.
Within a phase it makes disposable PostgreSQL IPC supervisors independent of the
phase group, so they can finish stopping their exact server and removing their data
after controller loss. Ordinary callers of `startDisposablePostgres()` retain their
existing behavior. Do not set this variable to manage unrelated processes.

The cluster watchdog owns data disposal. The launcher never removes a live cluster
or recursively deletes an unconfirmed temporary root. Normal exits wait for cleanup;
abrupt launcher death relies on the independent watchdogs and can leave an empty
outer `ctrverify-*` directory. Inspect the owned paths in `owned.json` before removing
such an empty directory. No database data is archived.

Each private `run-*` archive contains capacity information, owned process/path
identifiers, per-phase exit status and logs, and (on a normal launcher exit) the
aggregate result. Abrupt loss may leave an incomplete archive; absence of a passing
result is not success. Filesystem free bytes/inodes are measured before starting;
per-user quota is explicitly **not measured**. EDQUOT and ENOSPC are separate failure
categories, including failures reported by child phases. Classification retains
only a bounded diagnostic window and the category even when full output is
omitted. Missing executables are reported as `phase-launch-failed`, separately
from cancellation. Check the user's quota as well as filesystem capacity when choosing
storage.

Logs remove inherited credential values, database URLs, ANSI sequences, and control
characters. A phase exceeding 64 KiB of output has its entire text omitted to avoid
retaining a credential fragment; byte counts and exit evidence remain. That omission
also fails any phase requiring output evidence. Archive counts are operator managed:
retain the runs needed for review, then remove old completed `run-*` directories.
