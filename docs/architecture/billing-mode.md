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

## Failure behaviour

- The web process does not validate `BILLING_MODE` at startup. It starts, reports ready
  and serves pages. The API and worker validate at startup. Startup validation for the
  web app is tracked in https://github.com/CompleteTech-Review/completetech-review-engine/issues/1032.
- A value outside the four modes makes every page return HTTP 500 for that process. The
  response does not include the rejected value. The server log includes a `ConfigError`
  that names only the allowed values.
- Nothing in the web app turns this into a readiness signal. An orchestrator that only
  checks that the port answers will keep the process in rotation.
