# Planner comment runtime

**Source integration only:** migration 0037 is allocated for this planner contract. PostgreSQL, role, retention and loopback HTTP validation and catalog capture remain pending; the command and processor are not runtime-ready or merge-ready.

Refs #660, #662, #680 and #844; CTR-REQ-038/039/040/052. This is a bounded
replacement engineering contract. The original Product Spec section 19A was not
available. It does not establish generated-plan or independent-verifier acceptance.

`@ctr/planner` exposes an actual operator command and a queue-callable processor.
An operator imports an explicitly **unverified manual preview** for an existing
tenant-owned repository and issue. A signed, queued planner-App `issue_comment`
reference then triggers a fixed command parser. The processor reads the current
comment and issue from GitHub and obtains the author's current repository
permission. Only `admin`, `maintain` and `write` can authorize the exact preview
version and SHA-256. Payload permission claims do not grant authority.

The only supported mode is `plannerWrites:false`. `/approve-plan <version> <hash>`
records `dry_run_authorized`, which authorizes a preview only. `/write <version>
<hash>` produces a dry-run receipt. These states never authorize creating issues,
labels, milestones, Projects, fields or views. Recognized answers return an
explicit unavailable-regeneration reply. Malformed commands receive fixed help.
The future write saga must consume a genuinely verified draft and separately
approved write authority; neither is inferred from this preview.

Command routing examines the first nonblank line, with at most three leading
spaces. A lowercase reserved name (`/answer`, `/write`, `/approve-plan`) followed
by the end of the line or a character other than a Unicode letter, combining mark,
underscore or hyphen reaches the fixed parser. Thus missing-space arguments such
as `/answer5A6C` and punctuation such as `/answer:` receive the same sanitized help
as other malformed commands. The help never reflects the supplied arguments.
Extended command names such as `/answers`, `/writer`, `/write-up` and `/answeré`
remain unrelated slash commands. Ordinary discussion, quoted commands, fenced
examples and Markdown-indented code remain ignored. Routing does not grant
authorization or enable answer regeneration or non-comment writes.

## Supported operator command

Build the declared dependencies and command with `pnpm --filter @ctr/planner... build`.
The compiled executable is `packages/planner/dist/cli.js` (`ctr-planner` after deployment).
Its configuration is an absolute path to a regular, current-user-owned file with
no group or other permission bits. The final path component cannot be a symlink.
The database role must satisfy the checked tenant database profile; migration or
schema-owner credentials are refused. No `DATABASE_URL` fallback is used.

```json
{
  "tenantId": "11111111-1111-1111-1111-111111111111",
  "databaseUrl": "postgresql://planner:SYNTHETIC_PASSWORD@127.0.0.1/ctr",
  "databaseSchema": "public",
  "plannerWrites": false
}
```

The password above is a synthetic format example. Mount real configuration and
the planner App key through the deployment's secret mechanism. The fixed-origin
App client uses `CTR_PLANNER_APP_CLIENT_ID` and
`CTR_PLANNER_APP_PRIVATE_KEY_PATH`; it verifies the actual App identity and mints a
repository-scoped installation token. No command-line option overrides GitHub's
origin or accepts an installation ID from a queue message.

```bash
ctr-planner --config /run/secrets/planner.json preview REPOSITORY_UUID 42 /absolute/preview.json
ctr-planner --config /run/secrets/planner.json process OUTBOX_UUID
```

`preview` prints only an unverified-preview status, session ID, version and hash.
`process` prints a bounded categorical result with receipt IDs, never source text,
commands, App tokens or database credentials. It exits unsuccessfully for busy,
unavailable or uncertain work. A receipt is ackable only after durable persistence
and remote read-back. The command itself does not delete queue messages.

## Persistence, retry and isolation

Migration 0037 adds tenant-scoped sessions, immutable preview versions, attempts,
dry-run authorization, append-only permission observations, ignored-delivery audit,
fenced comment receipts and no-effect attestations. Existing app-qualified installation and repository bindings
remain operator-owned. Each operation rechecks current binding and suspension;
tenant or repository claims in the message body never select authority. The processor
reparses retained signed bytes using their retained transport type, checks the event,
delivery, action, installation and repository against stored metadata and requires the
JSON projection to match before selecting a command. Each processing attempt retains a
new observation. Before any live GitHub read, a validated delivery obtains an immutable
per-comment acquisition fence under the session lock. A newer issued fence supersedes
older acquisitions even if the older network response persists later; an unfinished or
cancelled newest acquisition remains blocking until a genuinely fresh acquisition
completes. A database-timed acquisition must be no older than 15 seconds and cannot
be in the future both at completion and at a final send check; persisting a delayed
response cannot renew its age. Valid ignored and sender-mismatched edits also invalidate
prior authority.
Final authorization and send intent select the observation completed for the latest
fence across all commands for that tenant, session and comment under the same lock.
The latest command attempt, actor and outcome must match the receipt; a newer edit,
denial or unavailable permission blocks the old receipt, and a fresh allow for a
different command cannot authorize it. Reobserving the old command can resume its
receipt only when the current live comment and permission again match. Immutable prior
decisions and uncertain send history remain intact. Locks are held
for each database transaction, not across the remote POST; a revocation immediately
after the final database check is not proven to cancel an in-flight remote request.
The checked tenant role must receive only required table privileges; database DML
grants do not independently prove that callers follow the processor protocol.

The processor commits an irreversible send intent before the only comment POST.
After a lost response or uncertain database confirmation, replay inventories the
bounded issue comments and looks for the exact marker, App identity and body hash.
It reads back an accepted created comment before confirming the receipt. Duplicate
or conflicting app-owned markers fail closed. Human and other-App comments are
never adopted or modified. An absent marker after an uncertain POST does not prove
the remote request failed, so replay does not blindly post again. An active fenced
owner may persist a no-effect attestation only for a confirmed pre-dispatch abort or
an explicit 429 rejection. A rate-limit rejection records a retry deadline at least one
minute away and honors valid Retry-After and reset headers, before another request for
the same comment. Unparseable or excessive retry timing remains uncertain. This
per-comment delay is not a global App-wide rate limiter. Final authorization and send
intent serialize through the issue-session database lock and recheck all receipts for
the same comment. A sending or uncertain receipt reserves that comment, as does an
unexpired rate deadline, including across distinct edited commands; other comments
remain independent. An unresolved send can therefore block later edits until it is
reconciled. SQL enforces phase, lease and attestation structure; it cannot independently prove a remote readback, absence of a
POST or a GitHub response. The application authorized to attest these facts is trusted.

Per-instance concurrency and operation deadlines are bounded. Cancellation before
confirmed persistence cannot report a successful receipt. Shutdown aborts and
awaits owned operations. These controls do not claim GitHub enforces uniqueness of
comment markers or that an unavailable remote outcome has been resolved.

## Validation and remaining acceptance

The eventual required database CI job must separately run the actual owned PostgreSQL/loopback
HTTP contract with `CTR_PLANNER_DATABASE_TESTS=1`; ordinary unit execution reports
that service case skipped. `@ctr/planner#test` forwards and hashes this flag and
`CTR_TEST_PG_BINDIR` under Turbo strict mode. A real child-process regression must check
both propagation and cache-key changes. Prepared service cases are not evidence
until that selected invocation executes successfully.

Focused parser, private-file, processor and transport tests supplement real
PostgreSQL/protocol integration; they do not substitute for it. Until the owned
service tests, frozen repository gates, two fresh independent exact-head reviews
and required CI run, this source is not merge acceptance. Prepared cases are not
passing evidence.

Live registered planner-App credentials, deployed tenant roles, interview and
draft generation, checkbox edits, independent-verifier proof, actual object writes
and complete shared-queue planner routing remain open. The review-only reference
consumer explicitly refuses planner work until composed with this processor and
validated as a whole. Keep parent planning and M4 issues open.

Rollback disables the command/processor and retains immutable audit, preview and
uncertain-send records. Never delete unresolved receipt history to force a retry.

Migration rollback requires the actual table-owning migration login, locks all nine
planner tables, disables FORCE RLS within the transaction, sets `row_security=off`
and refuses any retained row across tenants. These controls and owner visibility
require actual PostgreSQL validation; production retention and erasure remain separate.
