# Anthropic provider source profile

Refs #320/#321; `CTR-REQ-046`, `CTR-REQ-049`, `CTR-REQ-031`.
[ADR-0012](../adr/0012-provider-source-activation-boundary.md) authorizes source and
owned protocol testing while launch and terms approval remain open. This profile
implements the [provider port](provider-adapter.md), not a live-provider acceptance
claim.

`@ctr/provider-runtime` exports `AnthropicProviderAdapter`. It sends first-party
Messages requests to `https://api.anthropic.com/v1/messages` with API version
`2026-10-21` and an `x-api-key` header. The transport has no configurable endpoint,
OAuth/subscription fallback, ambient credential lookup, redirects or automatic
retry. A known consumer OAuth token prefix is rejected; an arbitrary string's
format cannot prove credential provenance or terms eligibility. The trusted vault
resolver remains responsible for supplying a commercial API secret.

## Cloud route status

`VertexAnthropicProviderAdapter` implements the same provider port using Google
Vertex AI's Anthropic raw prediction methods. Its provider identity is
`vertex-anthropic`, distinct from the direct adapter's `anthropic` identity.
Both adapters fix their provider identity at construction. Probe reports use that
identity. The caller still records the project and region.
Its trusted constructor requires a
Google project ID, a regional location, an access token and the same admission
callback as the direct adapter. It constructs both the HTTPS hostname and the
location path from the captured region, rejects `global` and malformed regions,
and follows no redirects. Requests cannot supply an endpoint or change the region.
The model remains subject to the direct adapter's closed text profile, response
identity check and operation bounds. Vertex uses version `vertex-2023-10-16`, a
bearer token and the regional `rawPredict` or `streamRawPredict` method. The token is not refreshed by the adapter; a trusted
caller must supply a current token and re-admit each operation.

This pins the requested regional endpoint, not a contractual guarantee of data
residency or a claim that every profile model is available in that region. Owned
synthetic tests do not establish live Vertex availability, response compatibility,
terms eligibility or conformance. [Issue #770](https://github.com/CompleteTech-Review/completetech-review-engine/issues/770)
tracks cloud conformance separately.

The registry recognizes `anthropic` only as the first-party connection. It has no
cloud identity or Region field, so this source adapter is not registered or enabled
for production. A cloud registry integration must bind admission to the exact
provider, project and region and resolve credentials only after admission. The
owner must approve applicable terms and a deployment before activation. The
[reconstructed product specification](../spec/product-spec-v1.2-reconstructed.md)
is a working reference, with [ADR-0012](../adr/0012-provider-source-activation-boundary.md)
defining the provider source and activation boundary.

## Admission and caller

Construction requires a trusted `authorize(signal)` callback. It must read current
authoritative connection/terms state; it is not an approval value supplied in a
request. The supported registry composition must deny missing, mismatched,
expired or revoked reviews before resolving credentials, and pass its exact
tenant/connection-bound re-admission function into this adapter. The adapter calls
it before every request. A denial or unavailable policy store sends no API key to
the network. The callback and its dependencies must honor cancellation.

The registry composition and persisted terms contract are tracked separately in
#327/#328. Until that integration is merged and verified, this package's source
and protocol tests do not establish the joined registry outcome. Importing a
class or supplying a synthetic test callback is not production activation.

## Bounded protocol

| Boundary          | Contract                                                                       |
| ----------------- | ------------------------------------------------------------------------------ |
| Request           | At most 128 messages and 1 MiB encoded JSON; nonempty text only                |
| Output tokens     | Default 1024; explicit positive safe integer at most 8192                      |
| Response          | At most 2 MiB decoded HTTP body, including SSE framing                         |
| SSE event         | At most 256 KiB; strict UTF-8 and JSON; LF, CRLF, CR and split UTF-8 supported |
| Error body        | At most 8 KiB; only normalized kind/status escapes                             |
| Deadline          | Default 5000 ms; trusted constructor may choose 100–30000 ms                   |
| Scope of deadline | Admission, headers, body reads and consumer stream time                        |
| Destination       | Fixed HTTPS origin/path; redirect is an error                                  |

Request and message DTOs must be plain records (Object or null prototype). Unknown
own fields, including symbol and nonenumerable properties and unrepresented tool
requests, are rejected rather than silently stripped; custom prototypes are rejected
so inherited context cannot be discarded. Message arrays use one captured length,
a safe integer from 1 through 128, and one read per numeric index and supported
message field. Custom array iterators are never read or called; indexed entries are
the entries validated and sent. Unreadable or oversized error diagnostics are
discarded while preserving the known HTTP status taxonomy; a caller cancellation
or deadline still takes precedence.

HTTP and SSE share one native error translator. `timeout_error` is a retryable
`timeout` even in an HTTP500 response; `billing_error` maps to nonretryable
`quota_exhausted`, and `conflict_error` uses the existing `invalid_request` policy.
HTTP errors retain their actual status. SSE errors do not invent a status from an
error name. The exact machine discriminator
`error.details.error_code = enforced_spend_limit_reached` on a native rate-limit
error is nonretryable `quota_exhausted` (HTTP 429 retains its status). Other 429
responses remain retryable `rate_limited`; missing `retry-after`, unknown or
malformed details and human-facing diagnostic text do not imply spend exhaustion.
The same discriminator is recognized if represented in an SSE error; local tests
do not claim that the vendor sends spend-cap errors through SSE.
Invalid SSE UTF-8, including an incomplete final sequence, is sanitized
`output_invalid` just like malformed SSE JSON. An explicit null token limit is
invalid input; only an absent/undefined value receives the default.

All system messages must precede conversation messages. The codec preserves their
order rather than moving later system instructions. `cacheSystemPrefix: true`
adds an ephemeral cache breakpoint to the last leading system block. It does not
promise a cache hit. Normalized input usage includes uncached, cache-creation and
cache-read tokens; the current port does not expose separate pricing buckets.

This bounded profile requires both a pinned vendor model identifier and known
default-off thinking behavior. `getAnthropicTextModelProfile(model)` is a pure,
source-qualified lookup used by the adapter and the supported registry binding.
Its closed `anthropic-default-off-text/v1` set is:

- `claude-sonnet-4-6`
- `claude-opus-4-6`
- `claude-opus-4-7`
- `claude-opus-4-8`

The official thinking reference lists all four as default-off. The vendor's model
versioning reference identifies these dateless 4.6+ IDs as pinned snapshots rather
than convenience aliases. This source fact is not an availability, conformance or
terms approval. The registry must reject every other model through the same lookup
before reading a key, and the adapter checks again before admission/network I/O.
Registry or request metadata cannot add an eligible model.

Claude 5+ and other adaptive-default models are outside this text-only profile:
even omitted thinking display can return a thinking block. The adapter neither
silently discards it nor sends a universal `thinking: disabled` override, which
some models reject. New eligibility requires a reviewed source-profile change.
A different served model is also rejected, because the current port has no separate
resolved-model provenance field. There is no alias rewrite or fallback model.

## Validation and completion

The shared core validator compiles the supported declarative schema into an owned
snapshot before I/O. Native JSON output receives the equivalent JSON Schema;
the response is parsed and locally validated again. Malformed/mismatched output
is `output_invalid`; there is no hidden repair attempt or publication side effect.
The current bounded profile accepts only text content, supported terminal reasons
and safe integer token counts. Tool use, thinking blocks, refusals and unexpected
semantic variants are not treated as successful text.
An upfront streaming refusal with no content blocks is `content_filtered`, just
like a refusal after text. Empty successful responses are invalid for both invocation
and streaming, including one or more text blocks whose concatenated text is empty.

A stream emits text deltas, then one completion only after a valid terminal
message, `message_stop` and clean HTTP EOF. Truncation, an error event, invalid
ordering, unsupported semantic blocks, cancellation or a deadline throws without
completion. Returning early from the iterator aborts its owned request. Future
informational event names are ignored within the bounded stream; known semantic
events remain checked. A caller must wait for completion before treating deltas as
whole output. Streaming does not accept a structured-output request under the
current core contract.

Retries and budgets belong to the gateway. Normalized retryable failures do not
cause this adapter to invoke the vendor again. No error includes prompt/response
bodies, credentials or raw transport/store messages. The API key is held in a
JavaScript private field so normal object enumeration/serialization omits it.

## Explicit capability probe

`probeProviderCapabilities(adapter, canonicalModel, signal)` is an operator action,
not a construction/import side effect or a step before ordinary calls. It performs
four adapter operations: invalid-request and pre-cancel rejection checks, then a
schema-constrained invocation and a text stream. A conforming adapter rejects the
first two before transport, leaving two potentially billable requests. An adapter
under test may be faulty and send all four operations; the probe does not enforce
a transport-level request or spend cap. Budget and authorize that possibility. It independently
validates the returned text/output identity, usage and completion, under an overall
30-second deadline. Each actual adapter operation retains its own smaller deadline.
The registry must admit this action against enabled, unrevoked, current terms
state before secret resolution and before each request; a probe must not require
preexisting healthy status, since it is how that observation is obtained.

A successful report identifies `ctr-provider-text-json/v1` and
`evidence: adapter-invocation`, with exactly the checks executed and aggregate
usage. Tool calls are unsupported. Live error injection, a cache hit, retention and
terms eligibility were not exercised. A failure produces no passing receipt and
performs no registry write. The registry caller owns truthful persistence and
transport provenance; the report alone cannot attest that a live vendor was used.

## Evidence limits and references

The test suite sends the actual codec/transport through exclusively owned loopback
HTTP/SSE using synthetic keys and a test-only interception of `fetch`. Production
does not expose that destination override. Shared supported-port cases also run
against `MockProviderAdapter`. Those checks are protocol and offline contract
evidence, not vendor account/retention approval or a live capability record. No
tool-call conformance is claimed; the port lacks that representation. Actual
provider conformance remains open. The registry stores
[probe receipts](model-probe-receipts.md#anthropic-acceptance-evidence).

Focused package checks are `pnpm --filter @ctr/provider-runtime test`,
`typecheck`, `lint` and `build`. To exercise emitted imports independently of
development packages, deploy with
`pnpm --filter @ctr/provider-runtime deploy --legacy --prod <empty-owned-directory>`
and run
`node packages/provider-runtime/test/production-proof.mjs <owned-directory>`.
The script redirects only its own process's fixed-origin requests to an exclusively
owned loopback server and labels its result `liveVendor: false`.

Protocol references:

- [Claude on Vertex AI](https://cloud.google.com/vertex-ai/generative-ai/docs/partner-models/use-claude)
  (regional raw prediction route; availability and behavior require live verification).

Direct Anthropic protocol references checked 2026-11-13:

- [Messages API](https://platform.claude.com/docs/en/api/messages/create)
- [Versioning](https://platform.claude.com/docs/en/api/versioning)
- [Streaming](https://platform.claude.com/docs/en/build-with-claude/streaming)
- [Structured output](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)
- [Cache accounting](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
- [Native errors](https://platform.claude.com/docs/en/api/errors)
- [Spend-cap discriminator](https://platform.claude.com/docs/en/api/rate-limits#reaching-your-spend-cap)
- [Default thinking modes](https://platform.claude.com/docs/en/build-with-claude/thinking)
- [Pinned model IDs](https://platform.claude.com/docs/en/about-claude/models/model-ids-and-versions)
