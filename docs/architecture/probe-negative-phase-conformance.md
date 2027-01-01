# Probe negative phase conformance

The capability probe has two independent negative checks before structured
invocation: a request with an empty structured output name must reject as
`invalid_request`, and an invocation using an already aborted signal must reject
as `cancelled`. A provider adapter that unexpectedly succeeds, reports the other
phase's error kind, or throws an untyped error must not produce a passing probe
receipt. The probe reports a bounded `output_invalid` provider error
and stops before the positive structured invocation and stream.

The focused suite uses local scripted adapters for both public probe entry points.
It also holds a completion-tracked operation started during the first check while
the second check fails, proving that `probeProviderCapabilitiesWithCompletion`
does not settle completion early. A conforming adapter follows the four-step trace
of `invalid_request` rejection, `cancelled` rejection, structured invocation, and
stream completion. Receipt usage includes only the positive invocation and stream.

Replay from the repository root:

```bash
pnpm --filter @ctr/provider-runtime exec vitest run test/probe-negative-phase-conformance.test.ts --maxWorkers=1
```

This is offline adapter-contract evidence. The suite uses synthetic responses and
does not enable provider transports, registry writes, activation, or live provider
access. It does not prove vendor behavior or transport provenance.
