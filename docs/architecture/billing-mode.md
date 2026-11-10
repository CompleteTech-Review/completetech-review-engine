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

`pnpm seed` and CI load synthetic paid, free, trial, pending-change (a scheduled downgrade
to free) and cancelled scenarios with disabled-channel billing accounts, subscriptions,
entitlements and usage-ledger records. The named states hold at the fixed reference instant
2026-11-10, so consumers must evaluate as of an instant. The contract, targeting rules,
ownership and runtime-consumption rules are in
[`packages/db/README.md`](../../packages/db/README.md#billing-fixtures). The fixture plan
names, limits and balances are test data, not prices or entitlement policy. The runtime does
not consume these entitlements yet: the review pipeline does not read them, so loading the
fixtures does not change what a review is allowed to do.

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
