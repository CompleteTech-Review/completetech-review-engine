# Snapshot migration owner compatibility evidence

Refs #1107 and PR #1095. Source baseline:
`c5a16553549ff3b1ddfc9563a8ef8ac5b7e5380d`.

The regression in `packages/db/test/snapshot-migration-owner.test.ts` first ran
against the original migration0028, using the real `runMigrations` runner and the
owned PostgreSQL16.6 fixture. The separately authenticated `ctr` table owner had
`rolsuper=false`, `rolbypassrls=false`, `rolcreaterole=false` and `rolcreatedb=false`.
It owned the migrated tables. Actual predecessor files were applied normally,
then fixture administration inserted historical snapshots for two distinct tenants.
No tenant context or elevated migration fallback was supplied.

Before: the new regression failed at normal0028 application with SQLSTATE42501,
`a valid tenant context is required`. PostgreSQL's error context identified its
FK validation SELECT from `commit_snapshots` LEFT JOIN `installations`, invoking
`tenant_context_id()`. Original0028 SHA-256:
`29d732059946f52da1b9b49589e554be80184bf08b26e8f26698251a85ed8ba0`.

After: the same normal owner applied0028, reversed the actual down file, and
reapplied0028 with both tenants' historical rows retained. Both RLS flags were
true after each successful operation. Deliberately failing CHECK DDL during up
and down restored FORCE on rollback. The up failure also rolled back all added
columns; its injected assertion verified both tables had granted
`AccessExclusiveLock` entries for the executing backend, RLS remained enabled,
and FORCE was temporarily false before the deliberate failure. Final checks
verified unchanged prior constraints/policies, a validated new FK, unchanged
owner attributes, and denial of contextless owner and runtime reads. An actual
separately authenticated non-owner, non-BYPASS runtime login saw only its tenant's
row and could not insert another tenant's row. Fixed0028 SHA-256:
`451c2c72e97606c4d5d7e1df45087173ec83a1ca51ceaad17516dc8b547379e1`.

Node24.22.3, pnpm10.33.0, PostgreSQL16.6, Vitest5.1.0 and TypeScript5.9.3 were used.
No dependency install was performed and the inherited DB dependency link was
preserved. The installed root DB/core graph was inspected and the DB manifest
matched this worktree. This is bounded migration/runtime evidence, not a fresh
worktree dependency-install or complete workspace-graph qualification.

Final selected execution used an ephemeral config with no resolver aliases:

```js
export default {
  test: {
    environment: 'node',
    globalSetup: ['./test/support/database-preflight.ts'],
    include: ['test/**/*.test.ts'],
    testTimeout: 15000,
  },
};
```

With that config saved temporarily as `packages/db/owner-proof.config.mjs`:

```bash
CTR_TEST_PG_BINDIR=/tmp/ctr-postgres16/bin CTR_FIXTURE_TESTS=1 \
  pnpm --filter @ctr/db exec vitest run \
  test/snapshot-migration-owner.test.ts test/snapshot-immutability.test.ts \
  test/commit-snapshot-store.test.ts \
  --config owner-proof.config.mjs --maxWorkers 1
```

Final result: **120 passed, zero failed or skipped**, three test files. An earlier
owner/store-only execution passed70 cases. The temporary config was removed
afterward. DB typecheck passed. Changed TypeScript passed
ESLint10.14.0 using the installed registry worktree tool and byte-identical ESLint
configuration; this is not an own-install lint gate. Changed supported files
passed Prettier and `git diff --check`. An initial prettier invocation could not
find the command in this worktree and an initial root-bin lint invocation found
stale ESLint9.39.5 with missing config dependencies; neither is counted as a pass.

A broader real PostgreSQL run including `snapshot-immutability.test.ts` produced
76 passed and **43 failed** across119 cases. Those43 existing tests expect raw
SQLSTATE on rejected runtime operations, while the current checked tenant wrapper
returns sanitized `TenantDatabaseError { reason: 'unavailable' }`. Positive capture
operations ran; the migration fixture used the actual normal owner throughout.
The production runtime error contract remains unchanged. The test assertions
were then reconciled: every rejected facade mutation checks the stable sanitized
error class/reason/message with no native code or cause, compares complete tenant
snapshot rows before/after, and confirms continued checked-role operation. Each
matching native SQL probe authenticates as the actual service role, checks its
role and tenant context, asserts the exact SQLSTATE, and always rolls back. A
native valid-capture positive control confirms this path accepts correct input.
The subsequent119-case run passed; after adding that positive control and the
explicit no-code/no-cause assertions, the final120-case run passed. The original
failure evidence is retained below; it is not relabeled passing.

Raw local logs are retained under `.orchestrator/snapshot-owner-fix/` at the
repository root. SHA-256:

| Log                  | SHA-256                                                            |
| -------------------- | ------------------------------------------------------------------ |
| `before.log`         | `343a8ce349de23b4fcad83d8350fbc4188a64433e718fe66db3727f4bfca9bde` |
| `after-no-alias.log` | `e9111a4b9603fb3969155b0e839768fad6c535683c4d2931b4e9a91f97e7cb96` |
| `after-final.log`    | `321594729363554050c1896613a530e446854af76831bbade7bebf0df3e4f531` |
| `after-selected.log` | `87993463f1f9e903a5852a20ea4b3fb1f1a6af8f8666cbcb4557d58a503c222a` |

At the time of this historical run, the canonical catalog and predecessor integration
remained pending. The current ordered chain and regenerated catalog, complete CI,
and two fresh exact-head reviews still require final validation. No merge, deployed
migration, production lock-duration qualification or self-review is claimed.
