# Provider adapter interface

<!-- ctr-key: CTR-E06-F01-T01 -->

Every model vendor is reached through one typed port, `ProviderAdapter`, defined in
`packages/core/src/provider.ts`. The port is pure: it holds shapes, the error taxonomy
and validation, and performs no I/O. Vendor adapters live outside `packages/core`.

## Surface

| Member                         | Purpose                                                                              |
| ------------------------------ | ------------------------------------------------------------------------------------ |
| `provider`, `capabilities`     | Adapter name, and whether it streams and supports structured output.                 |
| `invoke<T>(request, options?)` | Returns one `ProviderResponse<T>` with `text`, `output`, `finishReason` and `usage`. |
| `stream(request, options?)`    | Returns an `AsyncIterable<ProviderStreamEvent>`.                                     |

A request carries a validated model alias and a non-empty `messages` array. It may
carry `maxOutputTokens` and `structuredOutput: { name, schema }`, where `schema` is a
zod schema. The `options.signal` argument is an `AbortSignal` for cancellation.

### Example

```ts
import { z } from 'zod';
import { ProviderError } from '@ctr/core';
import { MockProviderAdapter } from '@ctr/review';

const verdict = z.object({ decision: z.enum(['approve', 'block']) });

const adapter = new MockProviderAdapter({
  respond: () => ({
    outcome: 'success',
    text: '{"decision":"approve"}',
    usage: { inputTokens: 40, outputTokens: 6 },
  }),
});

const response = await adapter.invoke({
  model: 'review-small',
  messages: [{ role: 'user', content: 'Is this change safe?' }],
  structuredOutput: { name: 'verdict', schema: verdict },
});
// response.output is typed as { decision: 'approve' | 'block' }

for await (const event of adapter.stream({
  model: 'review-small',
  messages: [{ role: 'user', content: 'Summarize the change.' }],
})) {
  if (event.type === 'text_delta') process.stdout.write(event.text);
}

try {
  await adapter.invoke({
    model: 'review-small',
    messages: [{ role: 'user', content: 'Is this change safe?' }],
  });
} catch (error) {
  if (error instanceof ProviderError && error.retryable) {
    // The gateway decides attempts and backoff; the adapter only classifies.
  }
}
```

## Structured output

`invoke` parses the model text as JSON and validates it with the request's zod schema.
`output` is the validated value and is typed by the schema. If the text is not JSON, or
does not match the schema, the call fails with `output_invalid`. The message never
includes the model text. An adapter that does not advertise `structuredOutput` rejects
such a request with `invalid_request` before calling the vendor.

## Streaming contract

A stream yields zero or more `text_delta` events and then exactly one `completed`
event carrying `finishReason` and `usage`. A failure is thrown from the iterator as a
`ProviderError`. No `completed` event follows a failure, so a consumer that sees
`completed` knows the response is whole.

## Errors

Adapters throw `ProviderError` for every failure. `normalizeProviderError(provider, raw)`
maps any thrown value into the taxonomy. Precedence is: a known error code, then an HTTP
status, then the error name, then `unknown`.

| Kind               | Typical source                                       | Retryable |
| ------------------ | ---------------------------------------------------- | --------- |
| `rate_limited`     | 429, `rate_limit_exceeded`                           | yes       |
| `timeout`          | 408, 504, `ETIMEDOUT`, `TimeoutError`                | yes       |
| `unavailable`      | 5xx, `overloaded_error`, connection errors           | yes       |
| `authentication`   | 401, 403, invalid key or permission codes            | no        |
| `invalid_request`  | 400, 404, 409, 413, 422, context length, bad request | no        |
| `content_filtered` | `content_filter`, `content_policy_violation`         | no        |
| `output_invalid`   | structured output failed parsing or validation       | no        |
| `cancelled`        | the caller's signal aborted, or `AbortError`         | no        |
| `unknown`          | anything unrecognized                                | no        |

Retryability is a property of the kind. Attempt limits and backoff belong to the
gateway, not to the adapter. The mapping above is a policy choice: a caller may not
retry `unknown`, which keeps unclassified failures visible.

`ProviderError.message` is built from the provider name and kind only. Raw provider
messages can echo prompts, responses or credentials, and the observability rules forbid
copying them into logs or spans. The raw value is not kept on the error.

## Mock adapter

`MockProviderAdapter` in `packages/review/src/mock-provider.ts` implements the port for
tests and offline runs. The caller supplies a `respond(request)` function returning a
fixture: a success with text, usage, optional finish reason and optional mid-stream
failure, or an error with a provider-shaped `rawError` that goes through the same
normalization. It makes no network calls and reads no credentials.

## Not in this change

- No vendor adapter. [ADR 0002](../adr/0002-managed-inference-providers.md) is Proposed,
  and provider terms review (#856) is open. Vendor adapters wait for that decision.
- No prompt-hash keyed fixture set. That is `CTR-E06-F01-T02`.
- No conformance suite across adapters. That is `CTR-E06-F02-T01`.
- No token or cost accounting per invocation. That is `CTR-E06-F04-T02`.
