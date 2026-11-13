# Terminal aggregate check publishing

This is the bounded terminal-check implementation of #392, using the existing
`CompleteTech Review` composer name. It does not implement the full queued →
in-progress lifecycle, annotations, native review events, branch-protection setup,
or production rate qualification. Those outcomes remain open. A successful send
does not mean the review passed: the exact composed conclusion can be `failure`.

## Trusted inputs and credentials

Run the command as a privileged operator. Its tenant and persisted run UUID are
server authority, never an unverified HTTP tenant claim. The command reads the
immutable worker execution receipt from migration 0024 and the administrator-owned
Review App repository binding from 0023. It accepts no raw review or check payload.
Suspended installations, archived repositories, closed PRs and changed bindings
cannot authorize a send. The transport also verifies the live PR remains open. The legacy primary installation column is not authority.

Provision a separate `NOSUPERUSER NOBYPASSRLS` login that satisfies the
[checked tenant-session contract](../architecture/tenant-database.md). It needs
schema usage, SELECT/UPDATE for row locking on `review_runs`,
`review_execution_evidence`, `repositories`, `pull_requests`,
`repository_installation_bindings` and `installations`, and SELECT/INSERT/UPDATE
on `github_publications`, `review_checks` and `check_publication_dispatch`. No
TRUNCATE, TRIGGER, ownership, role memberships, schema CREATE or global security
audit privileges are needed. Migration-owner credentials are rejected. The
installation/binding guards still reject identity changes by this service login.

Configure these values through the operator's secret/configuration mechanism:

| Variable                          | Contract                                                                |
| --------------------------------- | ----------------------------------------------------------------------- |
| `PUBLISHER_TENANT_DATABASE_URL`   | Dedicated checked service credential; no `DATABASE_URL` fallback        |
| `PUBLISHER_DATABASE_SCHEMA`       | Trusted migrated namespace                                              |
| `PUBLISHER_DASHBOARD_URL`         | Absolute HTTPS base, ending `/`, without credentials, query or fragment |
| `CTR_REVIEW_APP_CLIENT_ID`        | Review App client identity used to mint its JWT                         |
| `CTR_REVIEW_APP_PRIVATE_KEY_PATH` | Absolute path to a bounded RSA private-key file                         |

The transport verifies the authenticated `/app` numeric identity against the
administrator-provisioned binding, then mints a repository-specific installation
token with `checks:write` and `pull_requests:read` only (plus GitHub's metadata
read permission). A public token getter and arbitrary-URL transport are not
exported. Production requests use the fixed GitHub origin with redirects disabled.

## Dispatch and reconciliation

After migration and a configured persisted mock worker execution:

```bash
pnpm --filter @ctr/publisher dispatch dispatch <tenant-uuid> <persisted-run-uuid>
```

The duplicated `dispatch` is the pnpm script name followed by its subcommand. The
installed binary is `ctr-publish-check dispatch <tenant-uuid> <persisted-run-uuid>`.
The configured dashboard base becomes `runs/<persisted-run-uuid>`; this is a link
contract, not a claim that the dashboard run page is implemented or deployed.

The first database commit stores an immutable intent and payload, derived from the
actual trusted worker receipt. A claim commits `sending` before any external POST.
Claims have a 120-second lease, a UUID owner and a PostgreSQL bigint fencing epoch;
the runtime has a 60-second deadline and individual transport operations have a
10-second bound. A second claimant cannot send under an active lease. Cancellation,
lease loss or database failure never produces a passing completion response.

The publisher reads the current PR head, lists all bounded pages of check runs,
and reconciles the same app ID, immutable head and external marker. It never changes
human or other-app objects. A new check is created only under the first confirmed
create-eligible claim. The dispatcher reads the created check back and compares
its exact name, marker, head, conclusion, output and details URL, then reads the PR
head again. Only a confirmed final database commit records `published`. A push
between these operations can leave a check attached to the old immutable commit;
the local result is `stale`, not current-head completion.

The composer run ID is a deterministic semantic SHA-based identity; the database
run UUID identifies a particular persisted execution. The external marker is
`ctr-check:<persisted-run-uuid>:<numeric-app-id>`. They are deliberately distinct.
The worker already sanitizes the composed Markdown. The publisher validates the
terminal shape and limits without running the non-idempotent sanitizer again.

## Unknown sends and operator response

GitHub does **not** enforce uniqueness of `external_id`. No local key can prove
that an HTTP timeout means the external write did not happen. A transport loss,
invalid successful response, process crash after the sending commit, or lost final
database commit therefore requires reconciliation. An expired `sending` claim
can only reconcile, even if its prior process died before actually issuing POST.
An empty listing is not proof of nonacceptance and never permits another POST.

Re-run the same command to reconcile. If the exact app-owned check is visible, its
readback can finish the local record without a second POST. Missing or conflicting
evidence stays explicit and does not report success. Definite rate-limit rejection
persists supported `Retry-After` delays up to 1,000,000,000 milliseconds; a rate limit during readback retains uncertainty. An explicit delay outside that bounded contract fails closed without authorizing an earlier retry. A missing header uses a 60-second fallback. A read
failure before invoking POST can safely defer a create-eligible claim. Failed
pagination is never treated as an empty complete listing.

If an operator chooses to stop reconciliation:

```bash
ctr-publish-check abandon <tenant-uuid> <persisted-run-uuid>
```

Abandonment records cancellation in a fenced database transaction even while a retry is deferred. An active lease remains busy; retry abandonment after its owner finishes or its lease expires. It does not delete or
undo an already accepted remote check, and its response says the remote may exist.
It never authorizes a replacement POST for that run. Inspect the app-owned GitHub
check and retained intent before making any separate follow-up decision. Do not
delete records or reset `uncertain` to `prepared` with ad-hoc SQL.

JSON output contains publication state, the exact immutable head SHA and confirmed remote ID. A previously published record is a historical confirmation for that head; replay returns it without implying that the PR still points to that commit. Only
`state=published` exits zero; busy/deferred/uncertain/stale/failed/cancelled exits
two, while operational errors exit one. No payloads, private keys, installation
tokens, connection strings or raw upstream diagnostics are printed.

Database callback failures deliberately cross the checked tenant boundary as a
fixed `unavailable` error, including missing or cross-tenant records, conflicts
and lost leases. The dispatcher maps them to its fixed database failure; it does
not branch on private store guard reasons. Invalid input rejected before opening
a transaction can report `invalid_input`. Neither path prints SQL or row data.

## Verification and remaining acceptance

Store tests use real PostgreSQL 16 and a checked tenant login. The joined fixture
runs the supported worker command to create an actual receipt, then uses real
database transactions and an owned loopback HTTP server through the same bounded
GitHub transport. Tests cover replay, concurrent claims, accepted-write/local-commit
loss, uncertain absence, rate limiting, ownership and stale heads. This is source
acceptance against a controlled protocol fixture, not proof that a product App was
installed or that GitHub accepted a real write.

Run the joined suite explicitly after building its workspace dependencies:

```bash
pnpm exec turbo run build --filter=@ctr/publisher... --filter=@ctr/worker...
CTR_PUBLISHER_INTEGRATION=1 pnpm --filter @ctr/publisher test
```

`CTR_TEST_PG_BINDIR` may select the supported PostgreSQL binaries. Ordinary test
runs omit the joined database/HTTP fixture unless explicitly enabled. Turbo hashes
and forwards both inputs for the publisher test task. Required CI runs the joined
fixture separately; a skip is not integration evidence.

Native reviews/upserts #972, stale-review dismissal #403/#404, annotations #401,
merge-group publishing, the complete per-installation token bucket #400 and the
full check lifecycle #392 remain unfulfilled by this slice. Genuine installed-App
credentials, repository permissions, a deployed dashboard and production pacing
must be demonstrated before those outcomes close. Original §18/§4A specifications
were not recovered; these explicit engineering contracts follow established
requirements and the [current GitHub Checks API](https://docs.github.com/en/rest/checks/runs).

Rollback stops the dispatcher and preserves its rows. Migration 0025 refuses to
downgrade a nonempty dispatch table because dropping uncertain or confirmed send
evidence can cause duplicate writes after recovery.
