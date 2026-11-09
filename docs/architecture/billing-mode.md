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

## Not covered here

Seeded entitlements and fixtures (#685), real checkout or Marketplace flows, and
any pricing decision. Those are separate work items.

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

The guard reads the process environment, which is what Docker `--env-file` and the
deployment definition set. It does not read `apps/web/.env*`. Next.js loads those
files after the guard runs, so a bad `BILLING_MODE` set only in a `.env*` file is
still refused per request with HTTP 500 (see below). Keep `BILLING_MODE` in the
process environment.

Do not replace this with a Next.js `instrumentation` hook. Next catches an error
thrown there and keeps the server running.

Process-level tests in `apps/web/test/startup-guard.test.ts` run the real `dev` and
`start` scripts and the Dockerfile `CMD` against one build. They cover invalid values
(exit before listening), every valid mode, and the banner per mode.

## Failure behaviour

- A value outside the four modes stops the web process at startup, as described above.
- If a bad value still reaches a running process (for example from a `.env*` file),
  every page returns HTTP 500 for that process. The response does not include the
  rejected value. The server log includes a `ConfigError` that names only the allowed
  values.
- The API and worker validate their whole configuration with `parseConfig` at startup.
- Readiness: a refused process never listens, so an orchestrator that checks the port
  does not route to it.
