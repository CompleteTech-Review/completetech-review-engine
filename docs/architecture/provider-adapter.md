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

A request carries a model alias with no surrounding whitespace and a non-empty
`messages` array. It may carry `maxOutputTokens` and `structuredOutput: { name, schema }`,
where `schema` is a supported declarative zod schema. The `messages` array and the request are
declared `readonly`, so frozen or shared inputs need no copy. The `options.signal`
argument is an `AbortSignal` for cancellation.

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
// response.output is typed as { decision: 'approve' | 'block' } | undefined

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

## Request validation

`validateProviderRequest(provider, capabilities, request, operation)` runs before any
call and before the mock's `respond` hook. A rejected request fails with
`invalid_request` and never reaches a vendor.

- `invoke` rejects `structuredOutput` when the adapter does not advertise that
  capability.
- `stream` rejects every request when the adapter does not advertise streaming. It also
  rejects a runtime `structuredOutput` field on every adapter. The stream request type
  has no such field, so a value that appears at runtime is a caller error and is never
  silently ignored.

## Structured output

`invoke` parses the model text as JSON and validates it with the request's zod schema.
`output` is the validated value and is typed by the schema. `output` is `undefined` when
the request did not ask for structured output.

Supported declarations are plain strings, numbers, booleans, null, scalar literals,
string enums, arrays, objects, optional, nullable and nonoptional wrappers. Objects strip unknown
keys. Checks (including built-in bounds), refinements, transforms, coercion, defaults,
lazy schemas, unions, and other forms are rejected with `invalid_request` before the
fixture or vendor is consulted. Object shape properties must be data properties.
Declarations are limited to 32 levels and 1,000 nodes, and cycles are rejected.

The adapter compiles the declaration into an owned schema and evaluates that snapshot;
it never invokes the supplied schema's parsing methods or callbacks. This contract is
for ordinary programmer-created declarations, not a sandbox for hostile JavaScript
proxies, whose reflection traps can execute code. Malformed JSON or a mismatch produces
`output_invalid`, without retaining model text or validation details.

## Streaming contract

A stream yields zero or more `text_delta` events and then exactly one `completed`
event carrying `finishReason` and `usage`. A failure is thrown from the iterator as a
`ProviderError`. No `completed` event follows a failure, so a consumer that sees
`completed` knows the response is whole.

Request validation for a stream runs when iteration starts, before the fixture or
vendor is consulted. Cancellation is checked before each delta. A caller that aborts
gets `cancelled` on the next iteration step.

## Errors

Adapters throw `ProviderError` for every failure. `normalizeProviderError(provider, raw)`
maps any thrown value into the taxonomy. A `ProviderError` found anywhere in the value's
`cause` chain is returned unchanged.

The walk checks the thrown value, then its `cause`, up to three links below it, and
stops on a cycle. At each level the precedence is: a known error code, then an HTTP
status, then the error name. The first level that classifies wins. If none does, the
result is `unknown`. The walk exists because Node's native `fetch` reports transport
failures as `TypeError('fetch failed')` with the real code on `cause`.

| Kind               | Typical source                                                          | Retryable |
| ------------------ | ----------------------------------------------------------------------- | --------- |
| `rate_limited`     | 429, `rate_limit_exceeded`                                              | yes       |
| `quota_exhausted`  | `insufficient_quota` (even on a 429)                                    | no        |
| `timeout`          | 408, 504, `ETIMEDOUT`, `UND_ERR_CONNECT_TIMEOUT`, `TimeoutError`        | yes       |
| `unavailable`      | 5xx, `overloaded_error`, `ECONNRESET`, `ECONNREFUSED`, `UND_ERR_SOCKET` | yes       |
| `authentication`   | 401, 403, invalid key or permission codes                               | no        |
| `invalid_request`  | 400, 404, 409, 413, 422, context length, bad request                    | no        |
| `content_filtered` | `content_filter`, `content_policy_violation`                            | no        |
| `output_invalid`   | structured output failed parsing or validation                          | no        |
| `cancelled`        | the caller's signal aborted, or `AbortError`                            | no        |
| `unknown`          | anything unrecognized                                                   | no        |

Retryability is a property of the kind, and only `rate_limited`, `timeout` and
`unavailable` are retryable. Attempt limits and backoff belong to the gateway, not to the
adapter. The mapping above is a policy choice: a caller may not retry `unknown`, which
keeps unclassified failures visible. `quota_exhausted` is final because a spent quota
does not recover on a retry.

Reading a field of a thrown value can run user code, through a throwing getter or a
Proxy trap. Any such throw ends the walk as `unknown`, and the raw value is discarded
rather than rethrown.

`ProviderError.message` is built from the provider name and kind only. Raw provider
messages can echo prompts, responses or credentials, and the observability rules forbid
copying them into logs or spans. Messages from the thrown value and from every cause are
never copied, and the raw value is not kept on the error.

## Mock adapter

`MockProviderAdapter` in `packages/review/src/mock-provider.ts` implements the port for
tests and offline runs. The caller supplies a `respond(request)` function returning a
fixture: a success with text, usage, optional finish reason and optional mid-stream
failure, or an error with a provider-shaped `rawError` that goes through the same
normalization. It makes no network calls and reads no credentials.

A malformed fixture is a bug in the test, not a provider failure, so it is never
normalized into a `ProviderError`:

- `usage` must be non-negative integer token counts. Otherwise the call throws a
  `TypeError`.
- `streamFailure.afterChunks` must be an integer from 0 to the number of deltas. 0 fails
  before the first delta, and the delta count fails after all of them and before
  `completed`. Any other value throws a `RangeError` when the stream starts.
- `outcome` must be `success` or `error`. A success needs a string `text` and a valid
  `finishReason` (`stop` or `length`) when one is given. Any other shape throws a
  `TypeError`.

These checks cover runtime values from untyped JavaScript. They are not a general
boundary for the fixture type. The `MockProviderFixture` type is the contract for
typed callers, and the checks above only reject values that break it.

## Not in this change

- No vendor adapter. [ADR 0002](../adr/0002-managed-inference-providers.md) is Proposed,
  and provider terms review (#856) is open. Vendor adapters wait for that decision.
- No prompt-hash keyed fixture set. That is `CTR-E06-F01-T02`.
- No conformance suite across adapters. That is `CTR-E06-F02-T01`.
- No token or cost accounting per invocation. That is `CTR-E06-F04-T02`.

## Known limitations

- `ProviderError` is matched by `instanceof`. A second copy of `@ctr/core` in one process
  produces a `ProviderError` that the normalizer does not recognize, so it becomes
  `unknown`. A pnpm workspace has one copy, so this does not occur in this repository.
- The cause walk follows `cause` only. Errors that carry several failures in an
  `errors` array, such as `AggregateError`, are not inspected. An adapter that receives
  one should unwrap it before calling `normalizeProviderError`.
- Classification uses codes and statuses the caller supplies. Vendor-specific codes
  become part of the mapping when that vendor's adapter lands.
- `ENOTFOUND` is classified `unavailable` and is retryable. This is a policy choice. A
  permanent DNS misconfiguration is retried up to the gateway's limit.
- An outer error classifies by its own code, status or name before its cause is read. An
  `AbortError` that wraps a `TimeoutError` therefore classifies as `cancelled`. Vendor
  adapters with different wrapping should pre-map their errors.
- Request objects are programmer input and are read without a safety net. A request with
  a hostile getter is a caller bug, not a provider failure.
