# Rename during scope reduction fixture

This note records the repository-side behavior covered by the standalone Vitest
suite `packages/db/test/rename-during-scope-reduction.test.ts`. It builds on
`packages/db/test/installation-target-rename.pg.test.ts` and
`startInstallationLifecycleFixture` in
`packages/db/test/support/installation-lifecycle-fixture.ts`.

## Scenarios exercised

Each parameterized case starts from an active installation binding (`review`,
`github_app_id=201`) with three repositories (`301`, `302`, `303`) under owner
ID `42` and prefix `installation-org/`, plus a second App installation
(`planner`, `github_app_id=202`) sharing the same numeric installation ID
(`101`) and bound to all three repositories.

Across revisions `1`, `2`, and `3`, the suite applies both legal orderings of
target rename and repository removal:

1. **Rename then remove**: revision `2` renames `301`, `302`, and `303` to
   `renamed-org/`; revision `3` drops `303` from the `review` observation.
2. **Remove then rename**: revision `2` drops `303` from the `review`
   observation; revision `3` renames the retained `301` and `302` to
   `renamed-org/`. Because `303` is no longer in the `review` observation at
   revision `3`, its stored `full_name` remains `installation-org/gamma`.

In both orders, the suite verifies that:

- Retained numeric identities (`301`, `302`) resolve with the `renamed-org/`
  prefix, original default branches, archive flags, tenant ID, organization ID,
  and `review` installation ID.
- Removed repository `303` is absent from `review` bindings and stays unarchived.
- The `planner` App retains its own bindings to `301`, `302`, and `303`.

## Replay and refusals

After revision `3`, the suite closes the control database store, opens a fresh
store against the same fixture, and replays the older revision-`2` delivery
using its original `expectedRevision`, `expectedBinding`, and observation.
Because `installation_lifecycle_apply` resolves an existing delivery receipt
before checking the current revision, the replay returns
`{ status: 'replayed', revision: '2', state: 'active' }`, while the live binding
revision remains `'3'`. Receipt rows (including `created_at` and
`observation_sha256`) and repository binding rows match before and after replay.

The reopened store then checks two refusals:

- Submitting a fresh delivery UUID with the stale original revision-`0` binding
  rejects with `Installation control database unavailable`.
- Submitting a fresh delivery UUID with repository `ownerId` changed from `42`
  to `43` throws synchronously with
  `Installation control database invalid_input`.

Neither refusal changes the current revision, receipt rows, or repository
binding rows.

## Running

The suite is gated by the existing disposable PostgreSQL test flags:

- `DB_TESTS_REQUIRED=1`
- `CTR_FIXTURE_TESTS=1`

When neither flag is set, Vitest skips the suite. Running it requires local
PostgreSQL binaries (or CI with disposable PostgreSQL support).

## Limits

- This fixture tests the restricted PostgreSQL control role and reconciliation
  functions directly; it does not prove live GitHub webhook delivery,
  `installation_target` event routing, or automatic retries.
- The lifecycle observation contract carries account ID and each repository's
  owner ID and full name, but no organization login field, so
  `organizations.login` is not updated or asserted.
- The suite does not prove immediate admission denial or cancellation of
  already-running reviews for removed repository `303`.
- Only the `review` App binding is reconciled; the `planner` App keeps its own
  scope until reconciled separately.
