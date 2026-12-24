# Billing mode at run time

`BILLING_MODE` selects the customer billing channel: `disabled`, `marketplace`,
`stripe` or `invoice`. It defaults to `disabled`, and the platform must build, run
and test with `disabled` and no payment system.

## Contract

- `@ctr/config` exports `parseBillingMode`. An unset or blank value resolves to
  `disabled`. Any other value outside the four modes throws a `ConfigError` and is
  never ignored, so a typo cannot silently select a live channel.
- The web app reads the value on every request (`connection()` opts the route into
  dynamic rendering). It is never inlined at build time. The read is from the
  process's own environment, which is fixed when the process starts.
- Only the resolved mode is used. The raw environment is not passed to any client
  component, and no `NEXT_PUBLIC_` variable carries billing configuration. The banner
  module imports `server-only`, so a client component that imports it fails the build.

## Changing the mode

The same build or image honours whichever `BILLING_MODE` the process starts with. No
rebuild is needed, but a change does need a restart or redeploy:

- Set the new value in the deployment definition (compose file, Kubernetes manifest,
  or the platform's environment settings), then restart or recreate the web container
  or process with that value.
- Changing the environment of a running process is not picked up. Editing a compose file
  or exporting a variable in another shell does not change a process that is already
  running.
- Run the same image with the new value. A rebuild only changes the code.

## What `disabled` shows

- A labelled `Test mode` banner, rendered by the root layout above all pages. It is
  an `aside` landmark with text, not colour alone.
- No checkout, card, payment form or payment link. The current M0 shell has no
  payment flow for any mode, so the non-disabled modes render the same pages without
  the banner.
- No outbound request to a payment provider.

## Synthetic fixtures

`pnpm seed` and CI load synthetic paid, free, trial, pending-change, cancelled and
developer accounts. The historical five states are evaluated at 2026-11-10. The
developer fixture is separately bounded from 2026-11-01 through 2030-01-01 (exclusive).
Its override grants 100 mock reviews; the synthetic ledger contains 101 units, including
one safety unit. Fixture names, limits and balances are test data, not production prices
or entitlement policy. Loading a fixture does not provision a service credential.

Set `CTR_QUEUE_DEVELOPER_GRANT_MODE=fixture-v3` on the local-synthetic queue
reference process to require this fixture. The configured reference runtime requires
`BILLING_MODE=disabled` and rejects every other tenant. Independently of that flag,
admission for the deterministic developer fixture tenant always requires its grant. This
includes the standalone snapshot command and other callers of the shared admission store;
omitting the flag cannot bypass the check. The standalone admission and mock commands
reject an explicitly live `BILLING_MODE` for this tenant; unset and blank mean disabled.
For this fixture, both standalone commands apply the seed loader's local PostgreSQL
target checks, including query-string host overrides, and reject `NODE_ENV=production`.
Callers that inject an existing database pool must supply a trusted local pool.
Other synthetic tenants retain their existing reference behavior.

The admission transaction checks the actual login's operator-owned
`developer_review_credentials` row (OID, name, enabled state and half-open validity
interval), the tenant-bound developer entitlement and its half-open window, the active
synthetic account and subscription, and an authoritative disabled channel. It locks these
authority rows, captures the requested head, and reserves one review unit atomically with
the run. A serialized check counts all retained reservations against the 100-unit grant,
regardless of the account's mutable balance or safety reserve. Ledger headroom is enforced
separately. A retry must match the existing open reservation and does not consume another
unit. The login cannot alter ledger balances or reservations, or insert settlements.
Missing or expired authority, another tenant or login, a live channel, or exhausted headroom
fails admission. The direct mock execution command and reference worker also require the
matching open reservation for this fixture tenant. No payment service is called.

An operator must separately provision the restricted database login and its binding to the
fixture entitlement; migration 0056 grants no privileges or credentials. The role needs
read access to the authority rows, narrow column UPDATE privileges on them for PostgreSQL
row locks, and the existing snapshot and reservation privileges. The migration guards the
developer entitlement, credential bindings, and the developer fixture's account, channel
and subscription against runtime writes, even if those column grants exist. It preserves
the existing tenant-session checks and does not bind an arbitrary SQL endpoint. Provision
these privileges only for this local fixture and keep owner and migration credentials out
of the worker.

For a disposable database in the `public` schema, the following example adds the
billing-specific privileges and binding for an already provisioned non-owner login named
`ctr_local_reference`. Substitute the operator's actual login. It also needs the separate
snapshot admission and queue privileges documented for the reference runtime. Run this as
the schema owner or database administrator, never from a webhook or review request:

```sql
GRANT SELECT ON developer_review_credentials, entitlements, billing_accounts,
  billing_channels, subscriptions, usage_ledger_accounts, usage_reservations
  TO ctr_local_reference;
GRANT UPDATE (enabled) ON developer_review_credentials TO ctr_local_reference;
GRANT UPDATE (created_at) ON entitlements, billing_accounts, billing_channels, subscriptions
  TO ctr_local_reference;
GRANT UPDATE (updated_at) ON usage_ledger_accounts TO ctr_local_reference;
GRANT INSERT ON usage_reservations TO ctr_local_reference;

BEGIN;
SELECT set_config('app.tenant_id', '4bceca2b-8246-84fa-be81-1d9a5f874e6e', true);
INSERT INTO developer_review_credentials
  (tenant_id, role_oid, role_name, entitlement_id, valid_from, valid_to)
SELECT e.tenant_id, r.oid, r.rolname, e.id, '2026-11-01T00:00:00Z', '2030-01-01T00:00:00Z'
FROM entitlements e CROSS JOIN pg_catalog.pg_roles r
WHERE e.id = '23f7bf2b-7cd1-8f32-903c-9b3c53e7f6ca'
  AND e.tenant_id = '4bceca2b-8246-84fa-be81-1d9a5f874e6e'
  AND r.rolname = 'ctr_local_reference'
RETURNING tenant_id, role_name, entitlement_id;
COMMIT;
```

Verify that the insert returns exactly one row. Set `CTR_SNAPSHOT_TENANT_ID` to the
fixture tenant ID and configure the existing local queue, capture, worker and database
credentials. The role binding expires at the specified instant and does not authenticate a
person; the local reference runtime still depends on its trusted operator configuration.

Reservations remain open: mock execution does not yet record or settle usage. This is
conservative and eventually exhausts the fixture until an operator resets the disposable
environment. The execution credential also requires SELECT on `usage_reservations` for
this fixture. Review paths for other tenants do not acquire this developer permission.
This path establishes a local mock scenario, not paid billing, production identity
integration, live provider accounting or a completed production review.

The admission credential must also lack DELETE on every table whose deletion can cascade
to a reservation, including review runs and their cascading parents, ledger accounts,
billing accounts and tenants. It must lack TRUNCATE on reservations and every referenced
ancestor, regardless of the foreign key's delete action. Admission checks effective
privileges, including grants through PUBLIC, against the PostgreSQL foreign-key graph on
each transaction before capture and again before admission. The traversal is cycle-aware
and bounded to 16 edges; a deeper graph fails closed. Tenant database sessions separately
reject role memberships and TRUNCATE on protected tables. A non-cascading DELETE privilege
on an unrelated table is not by itself a denial.

The limit assumes the admission and execution credentials cannot mutate quota evidence.
The schema owner, superuser and other explicitly trusted maintenance principals can still
alter or delete reservations or balances; they must preserve the fixture's retained history
while the runtime is in use. These administrative principals remain outside the tenant
runtime boundary. The owned PostgreSQL scenario exercises the actual reference runtime and
handoff with controlled GitHub, queue and Temporal transports; it is not a hosted-service
integration test. The original fixture contract and targeting rules remain in
[`packages/db/README.md`](../../packages/db/README.md#billing-fixtures).

## Not covered here

Real checkout or Marketplace flows, and any pricing decision. Those are separate work items.

## Startup validation (web)

The web process checks `BILLING_MODE` before Next.js starts. The check is a Node
preload, `apps/web/scripts/startup-guard.mjs`, loaded with `node --import` by three
launch paths:

- `pnpm --filter @ctr/web dev` and `pnpm --filter @ctr/web start`, through the
  `dev` and `start` scripts in `apps/web/package.json`;
- the standalone container, through its `CMD` in `apps/web/Dockerfile`.

The guard calls the same `parseBillingMode` as the banner. Blank and unset values
count as `disabled`; whitespace-only values are invalid, as the parser defines them.

- A value outside the four modes exits the process with status 1 before it binds a
  port or prints the Next.js ready line. Nothing answers on the port.
- The message names the allowed modes only. It does not print the rejected value,
  and no other environment value is printed.
- Valid values start from the same build artifacts. Only the environment decides the
  mode.

The guard reads configuration the way Next.js does, so the value it checks is the value
the banner reads. It calls Next's own env loader (`@next/env`) on the app directory:

- Precedence is Next's. The process environment comes first, then `.env.<mode>.local`,
  `.env.local` (not in test mode), `.env.<mode>` and `.env` in `apps/web`. `<mode>` is
  `development` for `next dev` and `production` otherwise. A higher source that is valid
  hides a lower one that is invalid, as it does for Next.
- An invalid value in any of those files stops startup the same way an invalid process
  environment value does, before the port is bound.
- The container (standalone `server.js`) always resolves production-mode files. Its
  `server.js` sets `NODE_ENV=production` after the preload, so the guard loads
  `.env.production.local`, `.env.local`, `.env.production` and `.env` in `/app/apps/web`,
  whatever `NODE_ENV` the container was started with. A `NODE_ENV=test` container still
  refuses an invalid `.env.production` or `.env.local`, and it ignores `.env.test`, which
  it never reads. Local `next start` keeps the `NODE_ENV` it runs with, so under
  `NODE_ENV=test` it reads the test files instead. The image contains no `.env*` files:
  `.dockerignore` excludes `.env` and `.env.*`. The deployment definition or
  `docker run --env-file` sets the mode.
- The loader runs in an isolated instance, and `process.env` is restored to exactly what
  the process started with. Next's own loader therefore runs later with the environment
  its CLI gives it, so the dev server keeps the values the CLI sets (`NODE_ENV`,
  `NEXT_RUNTIME`).
- Every process the guard runs in validates the `BILLING_MODE` it starts with, so a
  process-environment value is always refused when it is invalid. Next forks its dev
  server and workers with this preload inherited. A real fork has Next's marker
  (`NEXT_PRIVATE_WORKER` or `IS_NEXT_WORKER`) and an IPC channel from its parent. Only that
  fork skips the app's `.env*` files, because its launcher already read them. The markers
  alone never skip anything, so setting them from outside does not weaken the check.

Do not replace this with a Next.js `instrumentation` hook. Next catches an error
thrown there and keeps the server running.

Process-level tests in `apps/web/test/startup-guard.test.ts` run the real `dev` and
`start` scripts and the Dockerfile `CMD` against one build. Each case writes its
`.env*` files into a temp fixture under the gitignored `.artifacts/` directory, never into
the checkout. The tests cover invalid values in each file (exit before listening),
precedence, the mode split between dev and production, every valid process-env mode,
and the banner per mode. They also cover the Next worker markers set from outside on
`start`, `dev` and the container, and check that the dev server's child keeps `NODE_ENV`
and `NEXT_RUNTIME` when `NODE_ENV` is unset. They also cover the container's production
file mode under `NODE_ENV=test`, and the local `start` control with `NODE_ENV=test`. They also check that the checkout's own
`.env*` files are unchanged.

## Failure behaviour

- A value outside the four modes stops the web process at startup, as described above.
- Residual: `next dev` reloads `.env*` files while it runs. The startup check does not
  run again, so an invalid value added to a `.env*` file during a dev session still
  returns HTTP 500 for each page until the dev server is restarted. `start` and the
  container do not reload env files.
- If a bad value reaches a running process by any other route, every page returns
  HTTP 500 for that process. The response does not include the rejected value. The
  server log includes a `ConfigError` that names only the allowed values.
- The API and worker validate their whole configuration with `parseConfig` at startup.
- Readiness: a refused process never listens, so an orchestrator that checks the port
  does not route to it.
