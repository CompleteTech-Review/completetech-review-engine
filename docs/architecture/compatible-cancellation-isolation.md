# Compatible adapter cancellation isolation

`packages/provider-runtime/test/compatible-cancellation-isolation.test.ts`
verifies cancellation and deadline isolation for concurrent structured
invocations sharing one internal `CompatibleInvokeAdapter`. It uses the real
`defineOpenAICompatibleProfile` factory, `CompatibleInvokeAdapter`, and an
injected offline byte exchange matching `compatible-invoke-adapter.test.ts`.

## What the suite covers

Each concurrent run starts two structured requests against the same adapter
instance with distinct owned Zod schemas (`schema_alpha` and `schema_beta`),
distinct `maxOutputTokens` budgets (`17` and `41`), distinct caller abort
signals, and separate `trackCompletion` observers. Both exchanges are held open
until the test releases them explicitly.

The suite asserts:

- **Cancellation isolation:** Aborting one invocation rejects only that call
  with `ProviderError({ provider: 'openai-compatible', kind: 'cancelled' })`,
  aborts only its exchange signal, leaves the sibling signal active, and lets
  the sibling complete with its own decoded output and usage.
- **Outstanding work tracking:** `trackCompletion` receives a settlement-only
  promise for the cancelled or timed-out exchange that remains pending even
  after the sibling completes, and resolves to `undefined` only after the
  abandoned exchange settles.
- **Late release containment:** In separate runs, the abandoned exchange is
  released with a valid payload carrying a sentinel string, an invalid JSON
  payload carrying the sentinel, and a rejected error carrying the sentinel.
  None of those payloads or errors surface in the sibling result, error
  messages, serialized errors, stacks, or `trackCompletion` settlement values.
- **Per-request decoder isolation:** When the sibling receives a valid payload
  matching the cancelled request's schema instead of its own, it fails with
  `output_invalid` without surfacing the sentinel.
- **Pre-cancelled boundary:** An already-aborted sibling fails immediately with
  `cancelled` without calling the exchange or registering completion work,
  while the active sibling completes normally.
- **Deadline isolation with fake timers:** With a shared `timeoutMs: 100`
  adapter and staggered starts, fake timers expire the first invocation with
  `timeout` while the sibling remains active and completes. All three late
  release outcomes (`valid`, `invalid`, `rejected`) remain contained, and the
  same adapter stays usable for a subsequent structured invocation.

## Verification boundary

This suite is offline synthetic evidence under
[ADR 0012](../adr/0012-provider-source-activation-boundary.md). It introduces
no endpoints, URLs, credentials, headers, HTTP clients, family-specific
assumptions, registry records, or production activation.

What remains unverified:

- Real network socket/stream abort propagation, TLS teardown, or HTTP proxy
  cancellation behavior across live or loopback transports.
- Endpoint-specific conformance, quirks, or capability probing for compatible
  server families (`vllm`, `sglang`, `ollama`, `llama.cpp`, `openrouter`).
- Live provider terms, retention approval, registry admission, and production
  activation decisions, which remain open under #333 and ADR 0012.

Run the focused suite with one worker:

```bash
pnpm --filter @ctr/provider-runtime exec vitest run test/compatible-cancellation-isolation.test.ts --maxWorkers=1
```
