# OpenAI-compatible Chat Completions codec (partial #333)

<!-- ctr-key: CTR-E06-F09-T01 -->

Child #1227 supplies a pure, offline source slice of #333. It is not a
`ProviderAdapter`, a live transport, a conformance result or a persisted probe.
#333, its #320 dependency and the #334 persisted-probe outcome remain open.
The separate native OpenAI API implementation is outside this codec's scope.

`defineOpenAICompatibleProfile` creates an immutable declaration for one of
`vllm`, `sglang`, `ollama`, `llama.cpp` or `openrouter`. Every declaration must
supply the exact request model, exact response model (including any explicit
alias), output-token field (`max_tokens` or `max_completion_tokens`) and
structured-output mode (`none`, `json_object` or `json_schema`). Family labels
select no implicit behavior or capability defaults. These are source declarations,
not observations of a particular deployment, model or server version.
Streaming and tool calls are explicitly unsupported. This source profile limits
identities and structured names to 1–256 UTF-16 code units with no surrounding
whitespace or control characters, a stricter name policy than the core port.

`encodeOpenAICompatibleRequest(profile, request)` accepts only factory-created
profiles and returns a frozen `{ body, decode }` pair. `body` is a JSON string;
`decode(rawJson)` returns the existing core `ProviderResponse`. The decoder binds
the model, explicit output budget and compiled schema from that encoding. DTOs
must have plain prototypes and data properties; getters and unknown fields are
rejected. Later caller mutation cannot change the body or decoder. Zod declarations
use the core's bounded declarative subset and owned-schema compiler. This is not a
sandbox for hostile JavaScript reflection traps or globally modified intrinsics.

This source subset requires 1–128 nonempty text messages, an explicit output
budget of 1–8192 tokens, at most 256 KiB of encoded request JSON and 1 MiB of
response JSON, measured as UTF-8 bytes. These are local safety bounds, not vendor
context limits. The decoder accepts only JSON strings, rejects unpaired Unicode
surrogates, and does not decode transport bytes; any future transport must reject
invalid UTF-8 before invoking it. It requires one index-zero assistant choice with nonempty text,
exact response identity, `stop` or `length`, and safe nonnegative integer usage
with a consistent total and no output-budget overrun. Cached prompt tokens are
included in prompt usage, not added again. Unsupported tool, reasoning, audio,
prediction usage and unknown semantic fields fail closed. Explicit refusals map
to `content_filtered`; malformed bodies and provider-error envelopes map to
`output_invalid`. Errors retain no provider text, prompt, credential or cause.

Structured output always undergoes local JSON/schema validation. Its validated
values and retained object keys are checked again for unpaired surrogates after
JSON parsing, including nested arrays/objects; empty strings and paired Unicode
remain valid. That traversal has a 32-level depth limit and a 1,048,576-value visit
ceiling, consistent with the existing schema-depth and raw-response byte limits.
Both modes also require the normalized compiled draft-7 schema to be at most
64 KiB as serialized UTF-8 JSON before a decoder can be returned. This cap is
independent of wire size and includes enum/literal strings and property keys.
The core's initial compilation and JSON-schema conversion happen before this
cap; it bounds accepted declarations, not peak compilation resources or hostile
JavaScript execution. The synthetic tests establish only the documented boundary
cases, not a resource-exhaustion guarantee. `json_object`
requests JSON syntax only; `json_schema` sends the compiled draft-7 schema with
`strict: false`, without claiming server-side strict-subset conformance. Neither
mode proves endpoint support. Invalid output never becomes a validated value.
There is no retry, repair, network call, endpoint, credential or executor input.
Future trusted transport composition must separately implement admission, terms,
endpoint ownership, deadlines and cancellation under [ADR 0012](../adr/0012-provider-source-activation-boundary.md).

Protocol references reviewed on 2026-11-18: [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create),
[Ollama's documented subset](https://docs.ollama.com/api/openai-compatibility),
[vLLM serving](https://docs.vllm.ai/en/latest/serving/online_serving/openai_compatible_server/),
[SGLang protocol source](https://github.com/sgl-project/sglang/blob/main/python/sglang/srt/entrypoints/openai/protocol.py),
[llama.cpp server](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md),
and [OpenRouter Chat Completions](https://openrouter.ai/docs/api/api-reference/chat/send-chat-completion-request?explorer=true).
These document protocol shapes; they do not certify this implementation against
an endpoint. Token-field and structured-output differences remain explicit.

The tests use hand-authored synthetic JSON for all five labels and supported
mode variants. They demonstrate only local codec validation and mutation/error
boundaries. Concurrent requests with different declared token fields, output
modes and response aliases are also checked for isolation, including rejection
of a response presented to the wrong decoder. Full #333 acceptance still requires the admitted adapter integration,
actual endpoint/version qualification, applicable #320 conformance and separately
authorized live evidence. No terms, retention or production eligibility is implied.
