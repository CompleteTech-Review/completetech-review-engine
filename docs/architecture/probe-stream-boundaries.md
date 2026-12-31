# Probe stream byte and event boundary tests

Offline boundary tests in
`packages/provider-runtime/test/probe-stream-boundaries.test.ts` exercise the
interaction between the two independent stream limits in
`packages/provider-runtime/src/probe.ts` through both public entry points:
`probeProviderCapabilities` and `probeProviderCapabilitiesWithCompletion`.

The suite uses an owned async iterator (`next` and `return` counters plus a
closed flag) and the existing `mock` adapter conventions. No network requests
are performed, supported capabilities are unchanged, and no live provider
conformance is claimed.

## Local command

```bash
pnpm --filter @ctr/provider-runtime exec vitest run test/probe-stream-boundaries.test.ts --maxWorkers 1
```

## What the tests establish

- **Exact UTF-8 byte ceiling under the event limit:** Two multibyte
  `text_delta` events (`'🌍'` 4-byte and `'€'`/`'é'` 3- and 2-byte characters)
  totaling 65,536 UTF-8 bytes (fewer than 65,536 UTF-16 code units) plus
  `completed` succeed with a `ctr-provider-text-json/v1` receipt whose `usage`
  equals the sum of the invoke and stream usage.
- **One byte over the UTF-8 ceiling under the event limit:** Adding a single
  1-byte `'a'` delta (65,537 UTF-8 bytes across 4 total events) rejects with
  `ProviderError` (`kind: 'output_invalid'`), stops before reading `completed`,
  produces no receipt, and closes the iterator via `return()`.
- **Exact event limit including `completed`:** 65,534 empty `text_delta`
  events, one 2-byte multibyte delta, and one `completed` event (65,536 total
  events, 2 UTF-8 bytes) succeed and record the summed receipt usage.
- **One event over the limit with `completed` as event 65,537:** 65,535 empty
  `text_delta` events, one 2-byte multibyte delta, and one `completed` event
  reject with `ProviderError` (`kind: 'output_invalid'`) and produce no receipt,
  confirming the terminal `completed` event counts toward the event ceiling.
- **Deferred cleanup settlement on overflow:** On UTF-8 byte overflow (both
  entry points) and event overflow (`probeProviderCapabilitiesWithCompletion`),
  iterator `return()` is invoked once and `completion` does not settle until
  the deferred cleanup promise resolves.
