# Billing mode at run time

`BILLING_MODE` selects the customer billing channel: `disabled`, `marketplace`,
`stripe` or `invoice`. It defaults to `disabled`, and the platform must build, run
and test with `disabled` and no payment system.

## Contract

- `@ctr/config` exports `parseBillingMode`. An unset or blank value resolves to
  `disabled`. Any other value outside the four modes throws a `ConfigError` and is
  never ignored, so a typo cannot silently select a live channel.
- The web app reads the mode on every request (`connection()` opts the route into
  dynamic rendering). It is never inlined at build time, so the same image honours a
  changed environment without a rebuild.
- Only the resolved mode is used. The raw environment is not passed to any client
  component, and no `NEXT_PUBLIC_` variable carries billing configuration.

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

## Operating

Set `BILLING_MODE` in the web container's environment. Restarting the process is not
needed for the value to take effect, because it is read per request. An invalid value
makes the affected pages return an error rather than render in an unknown state.
