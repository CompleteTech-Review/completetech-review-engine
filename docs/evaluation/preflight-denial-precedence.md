# Reservation preflight denial precedence

`packages/model-registry/test/preflight-denial-precedence.test.ts` replays the real
`admitReservation` function with fixed evidence timestamps and a recording reserve
callback. The replay uses no provider calls and does not make a real reservation.

## Observed behavior

When multiple evidence checks fail in one returned evidence set, the function
reports the first failure in its current validation sequence: authorization,
capabilities, region, spend, then health. Repairing each reported failure exposes
the next one. After all five values are repaired, the callback is invoked exactly
once. This records implementation precedence for diagnosis; it does not define a
public error policy.

Evidence for every check must match the full requested selection, including the
model version. Stream requests require streaming capability. Invoke requests only
require structured output capability when structured output was requested. Spend
headroom equal to the maximum requested cost passes; one micro less is denied.
Cancellation while the evidence supplier is pending returns `cancelled` and never
reserves, while a supplier rejection returns `unavailable`.

## Replay

Run the focused test with:

```bash
pnpm --filter @ctr/model-registry exec vitest run test/preflight-denial-precedence.test.ts --maxWorkers=1
```

These offline doubles establish the returned reasons and callback behavior for the
covered cases. They do not prove authoritative evidence sourcing or atomic spend
enforcement in an integrating server.
