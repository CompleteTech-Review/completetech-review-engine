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
- `invoke` rejects a `structuredOutput` whose `name` is not a non-empty string. A missing, empty or
  non-string name, and a structured output that is not an object, fail with `invalid_request` before
  the schema is compiled, before a fixture is looked up and before a `respond` hook runs. The name
  is checked as written. It is not trimmed, and no pattern is applied. A whitespace-only name is
  therefore accepted. No whitespace policy is defined yet. The validator reads `structuredOutput`
  once. The name it checks is the name the prompt identity and the responder use, so a getter that
  returns a different value on a later read cannot change what was checked. The same holds when that
  one read is `undefined`: the request the adapter answers carries no `structuredOutput`, and a
  later read of the caller's field is never performed, on `invoke` or `stream`. This guarantee
  covers `structuredOutput` only. Other request fields are still read where they are used, and
  request objects are programmer input, as the port's error section notes.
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

`invoke` validates the request once and passes the responder a request whose
`structuredOutput` is a frozen copy of the validated name and compiled schema, not the
caller's object. The responder therefore sees the name that was checked. When validation
finds no structured output, the responder's request has no `structuredOutput` property at
all, so a later value on the caller's object is never seen. `stream` gives its fixture
lookup the same snapshot. Its other fields (`model`, `messages` and `maxOutputTokens`)
are copied as they are read at that point.

A malformed fixture is a bug in the test, not a provider failure, so it is never
normalized into a `ProviderError`:

- `usage` must be non-negative integer token counts. Otherwise the call throws a
  `TypeError`.
- `streamFailure` must be an object with `afterChunks` and `rawError`. Otherwise the call
  throws a `TypeError`.
- `streamFailure.afterChunks` must be an integer from 0 to the number of deltas. 0 fails
  before the first delta, and the delta count fails after all of them and before
  `completed`. A value outside that range throws a `RangeError` when the stream starts.
  This is the contract for a `respond` hook. A fixture set rejects a negative or
  fractional `afterChunks` at build time with a `TypeError` instead (see below).
- `outcome` must be `success` or `error`. A success needs a string `text` and a valid
  `finishReason` (`stop` or `length`) when one is given. Any other shape throws a
  `TypeError`.

These checks cover runtime values from untyped JavaScript. They are not a general
boundary for the fixture type. The `MockProviderFixture` type is the contract for
typed callers, and the checks above only reject values that break it.

A `MockProviderAdapter` takes exactly one source of responses. `respond` is a caller
function. `fixtures` is a prompt-hash keyed set, described below. Passing both or neither
throws a `TypeError`.

## Prompt-hash fixtures

`definePromptFixtures(entries)` in `packages/review/src/prompt-fixtures.ts` builds an
immutable set that maps one provider request to one fixture. Pass the set as
`new MockProviderAdapter({ fixtures })`. The adapter accepts only a set that
`definePromptFixtures` built. A hand-built object, a plain `{}` or a copy of a set is
rejected with a `TypeError`, so no default answer can be introduced for an unknown prompt.

- The same prompt always returns the same fixture, across adapter instances, copies of
  the request, `invoke` and `stream`.
- A prompt with no fixture throws `MissingPromptFixtureError` from `invoke`, or on the
  first step of `stream`. It is not normalized into a `ProviderError`, and it is never
  answered by a heuristic, a default or a live call.
- Two entries with the same prompt are rejected, even when their fixtures are identical.
- A malformed entry, request or fixture throws a `TypeError` when the set is built. This
  includes a `streamFailure` whose `afterChunks` is not a non-negative integer. Its upper
  bound is still checked when the stream starts, because it depends on the chunk size.
- Each fixture is validated and resolved when the set is built. A raw error is classified
  then, into an owned, frozen `{ kind, statusCode }`. The caller's error object is not
  kept. Changing it afterwards cannot change the kind of later failures, and a lookup
  result is frozen.

### Identity (`ctr-prompt-fixture/v1`)

`promptFixtureKey(request)` returns `sha256:` followed by the SHA-256 of canonical JSON.
The JSON has these fields in this order:

| Field              | Included as                                                                      |
| ------------------ | -------------------------------------------------------------------------------- |
| `identity`         | The version string `ctr-prompt-fixture/v1`                                       |
| `model`            | The model alias, exactly as written                                              |
| `messages`         | Each `{ role, content }` in order. Content is compared byte for byte.            |
| `maxOutputTokens`  | The limit, or `null`                                                             |
| `structuredOutput` | `null`, or `{ name, schema }` where `schema` is a descriptor of the owned schema |

The schema descriptor records type tags and literal values, which keep their JavaScript
type, so `'1'` and `1` differ. Enum values follow the `Object.values` order of the enum's
entries. Integer-like values therefore sort ascending first, and other values keep their
declared order. For example, `z.enum(['2', '1'])` and `z.enum(['1', '2'])` have the same
key, and `z.enum(['b', 'a'])` and `z.enum(['a', 'b'])` do not. Object fields follow
`Object.keys` order. The descriptor is read from the schema that `validateProviderRequest`
compiles, so raw Zod objects are never hashed. An unknown node throws, so a future Zod
change cannot silently change keys.

Excluded, because they do not change the response: the abort signal, the provider name
and the adapter's capabilities. A `stream` and an `invoke` of the same request share a
key. Whitespace, case, role and message splits all change the key. The regression tests
cover 30 request variants, each changing one field, and every key in that list is
distinct.

Changing any rule above changes keys. That is a fixture format break and needs a new
identity version. The v1 digests are pinned in `prompt-fixtures.test.ts`, so an
accidental change fails the tests.

### Review bridge

`FixtureReviewGateway` in `packages/review/src/fixture-gateway.ts` runs the review
pipeline from a provider adapter. It sends `buildReviewRequest(files)`, a prompt made from
the file paths and contents. It maps the returned structured findings into the same
`Finding` shape the heuristic produces. Pass it explicitly to `runMockReview`:

```ts
const adapter = new MockProviderAdapter({
  fixtures: definePromptFixtures([
    { request: buildReviewRequest(files), fixture: { outcome: 'success', text, usage } },
  ]),
});
const result = await runMockReview(input, new FixtureReviewGateway(adapter));
```

The default `runMockReview` still uses `MockModelGateway`, which runs heuristics. It does
not read fixtures. The bridge is opt-in. The prompt depends on the files and not on the
head SHA, so the same files reuse one fixture across commits. The review fixture text must
match `ReviewFindingsSchema`. The bridge also validates structured output at runtime,
including output returned by a custom adapter. Invalid shapes, source values, and finding
ranges reject the entire output with a bounded error; adapter errors retain their existing
normalization. Fingerprint and anchor errors retain their bounded semantics. The schema,
prompt, and fixture-key algorithm have not changed.

All valid findings from this provider bridge have `model_inferred` evidence, regardless
of their declared source. The provider port supplies no authenticated tool receipt, so a
scripted `static_tool`, `test`, or `runtime` claim is advisory rather than proof that a tool
ran. This changes the prior scripted-fixture decision and lifecycle behavior; identities
and anchors remain based on the same inputs. The separate default heuristic supplies its
own static-tool evidence and is unchanged. This opt-in dry-run source path does not confer
production composition or live-provider authority.

## Offline contract scope (partial #320)

This is a partial source slice for `CTR-E06-F02-T01` (#320). It is not the full issue,
and it does not close #320.

- **What is covered.** A shared offline contract in
  `packages/review/test/offline-adapter-contract.ts` runs against both response sources of
  `MockProviderAdapter`: the `respond` hook and a prompt-keyed fixture set. It checks
  nonstructured and structured invocation, schema-valid and schema-invalid output, usage,
  finish reason, capability rejection before any work, the name rule above, normalized
  failures without raw text, a call aborted before it starts, a stream aborted between
  deltas, a scripted stream failure between deltas, ordered Unicode deltas, and exactly one
  `completed` event on success and none on failure. The fixture-driven review bridge,
  `FixtureReviewGateway`, is exercised with synthetic output that claims only model
  judgement. That output keeps `model_inferred` evidence and stays open.
- **What this does not prove.** These cases are offline mock evidence. Separate
  owned HTTP/SSE tests exercise the native Anthropic and OpenAI adapters, but do not
  establish live vendor conformance. The registry stores the narrower probe receipts
  described below, not results for the entire suite. The port has no tool-call
  representation, so tool-call behaviour is not tested, and no test claims otherwise. The
  console and test-run output is not a registry record.
- **How each source shows a rejection.** In `respond` mode a responder count of zero shows
  the responder never ran. In `fixtures` mode there is no count. A `ProviderError` that is
  not a `MissingPromptFixtureError` shows the name check answered before the lookup, since
  a lookup would have missed and thrown the miss error. The core schema-probe test shows
  the same ordering without a source. The identity check also rejects a missing,
  non-string or null name on its own, so those fixtures-mode cases do not depend on the
  core guard. Only the empty name and a null structured output do.
- **Unchanged fixture identity.** The `ctr-prompt-fixture/v1` identity is unchanged. A valid
  name keeps its exact bytes in the key. The v1 digests pinned in
  `prompt-fixtures.test.ts` still hold, including one for a padded name with non-ASCII
  characters. The only observable identity change is that the empty name, which was
  accepted before, is now rejected when a key is computed and when a fixture set is built.
- **Still open for full #320 acceptance.** (1) Actual vendor acceptance and conformance
  for every enabled adapter, beyond owned protocol evidence. (2) A tool-call
  representation and its contract. The current port has none. (3) Evidence for the
  complete conformance suite beyond the stored text and JSON profile. (4) Live acceptance under
  separate authorization. That depends on the decision in
  [ADR 0002](../adr/0002-managed-inference-providers.md) and on provider terms (#856).

## Current source inventory and remaining outcomes

- `@ctr/provider-runtime` supplies bounded first-party Anthropic and OpenAI adapters.
  [ADR 0012](../adr/0012-provider-source-activation-boundary.md) permits source and
  owned protocol testing; [ADR 0002](../adr/0002-managed-inference-providers.md)
  remains Proposed for launch and provider terms review (#856) is open. Registry
  admission and current terms evidence remain necessary for production activation.
- No switch of the default heuristic gateway to fixtures. The bridge is explicit.
- Owned supported-port cases run against the mock and actual Anthropic HTTP codec.
  The same `probeProviderCapabilities` profile also runs against the mock and both
  native adapters using synthetic, owned transports; OpenAI name rejection is checked
  before schema access, admission and transport. The probe performs explicit adapter invocations
  and reports the exact tested profile, unsupported tool calls and unexercised
  live error/cache/terms/retention conditions. The registry runtime stores
  [bounded probe receipts](model-probe-receipts.md) with the model version and
  health update. Transport provenance remains unattested. Live conformance remains
  open under `CTR-E06-F02-T01`.
- The port and probe expose token usage, including cached input totals for
  Anthropic. Durable per-invocation costing/reconciliation remains
  `CTR-E06-F04-T02`.

## Recording sanitized replay fixtures

The [fixture recorder](fixture-recorder.md) explicitly captures an authorized
adapter invocation into a bounded, redacted local fixture store for deterministic
mock replay. Its static public-token policy is trusted source configuration;
schema validation alone does not establish privacy. The recorded content is
sanitized and is not an exact copy of the private response.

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
