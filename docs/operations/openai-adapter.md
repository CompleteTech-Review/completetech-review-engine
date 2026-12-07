# OpenAI adapter source and offline evidence

Refs #331 (`CTR-E06-F07-T01`), #332; CTR-REQ-045 and CTR-REQ-047.

`OpenAIProviderAdapter` implements the existing text/JSON provider port through
`POST https://api.openai.com/v1/responses`. It is source-only: no runtime registry
route, environment credential lookup, default model, or activation is added.
Trusted composition must supply a commercial API credential, an explicit canonical
serving model and an admission callback that re-reads current connection-bound
terms for every call, following [ADR-0012](../adr/0012-provider-source-activation-boundary.md).
A no-op callback belongs only in owned tests. Construction performs no I/O.

The caller must qualify the exact model against this bounded profile before
activation. The constructor's model syntax check is not qualification or proof of
availability. Mutable aliases whose returned model differs are rejected. This
change asserts no supported commercial model list and sends no universal reasoning
parameter. Models that return reasoning items cannot use this text-only profile.

The adapter supports one assistant output message with one text part, explicit
usage, `stop`/`length`, and streamed lifecycle events. Tools, reasoning, multimodal
content, annotations, background responses and persisted conversation references
are unsupported. Unknown request fields and unsupported output fail closed.
Structured invocation uses strict JSON schema and independent local validation;
its schema root must be an object, all fields required (nullable is supported),
with the core declarative subset, at most 10 nesting levels, 250 values per enum
and 32 KiB serialized.
Streaming structured output is unsupported by the port. Plain text never becomes
a validated decision. Empty text is permitted in a present text part; absent
output, missing usage, mismatched IDs/models and incomplete framing are rejected.

Limits are 128 input messages, 1 MiB request, 2 MiB response, 256 KiB SSE event,
8 KiB error body and 16–8192 output tokens (default 1024). A 100–30000 ms deadline
(default 5000) includes admission, headers, body and consumer pauses. Caller abort
and iterator return close the operation. No retries or redirects occur. Secrets
use private storage; diagnostics expose only fixed OpenAI-tagged classifications.
`store: false` requests no response storage; it is not a retention/terms attestation.

Protocol sources checked 2026-11-18 (official documentation):

- [Responses create](https://developers.openai.com/api/reference/resources/responses/methods/create)
- [Responses streaming events](https://developers.openai.com/api/reference/resources/responses/streaming-events)
- [Structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs)

Run `pnpm --filter @ctr/provider-runtime test` after dependency builds. The new
`openai.test.ts` intercepts every fetch, sends synthetic credentials only to an
owned loopback HTTP server, and exercises the production codecs and cancellation.
This is actual loopback HTTP/SSE I/O, not commercial authentication or live vendor
conformance. The synthetic model name deliberately makes no availability claim.

The shared `probeProviderCapabilities` explicitly admits OpenAI. Eight owned
loopback cases exercise that probe through the production adapter: receipt
identity and usage, no transport for invalid/pre-cancelled checks, authentication
denial, cancellation and invalid output. A successful receipt says
`adapter-invocation`; it does not encode live transport provenance or mutate the
registry. Tool calls remain unsupported, and live errors, cache hits, terms and
retention remain unexercised by the probe. The test harness separately establishes
owned loopback provenance. Failed probes return no passing receipt.

#331 remains open for actual commercial authentication. #332 still needs
real-provider conformance and persisted capability provenance. Registry/runtime
integration and capability-record storage remain offline engineering gaps;
this change neither activates a connection nor stores a capability record.
After that integration and approved terms, a budget and credentials, an operator
must qualify a canonical model, perform an explicitly authorized commercial probe
and store its exact profile/model/revision and transport provenance. That live
action was prohibited in this campaign. Revert the shared probe admission, export
and new source to roll back; no external state changed.
