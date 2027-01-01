# 0012 — Provider source and activation boundary

- **Status:** Accepted (delegated engineering decision)
- **Date:** 2026-11-13
- **Owner:** CompleteTech LLC
- **Tracking:** #320, #321, #248, #856; `CTR-REQ-046`, `CTR-REQ-049`, `CTR-REQ-031`
- **Supersedes:** only the source implementation restriction in [0002](0002-managed-inference-providers.md); launch selection and terms acceptance remain proposed

## Authority and context

The current program instruction delegates implementation and documented project
decisions to the orchestrator. This is that delegated engineering decision, not a
separate human approval, accepted provider contract, retention review, or recovery
of the unavailable original source specification.

ADR-0002 recommends Anthropic, OpenAI and an open-weights path through Bedrock. Its
launch and terms outcomes remain open. A prohibition on all implementation would
also prevent verifying the security boundary that must precede activation.

## Decision

Implement disabled-by-default source for the recommended first-party commercial
API transports. The first bounded profile is Anthropic Messages using a commercial
API key, a fixed first-party origin, and the existing typed provider port. This
does not enable subscription runtimes, accept legal terms, select a production
account/model, or authorize a live call. OpenAI and cloud transports require their
own source implementations and evidence; their presence is not implied.

The supported production composition is the persisted registry caller. Before
resolving a secret or constructing a live adapter, it must check an authoritative
current review bound to the tenant, exact immutable connection revision, provider,
and configured activation contract version/hash. Missing, rejected, expired,
revoked, mismatched or unavailable evidence denies activation. A mutable boolean
in a request or environment is insufficient. API-key sourcing and subscription
terms are distinct: the subscription preflight alone does not approve a managed
commercial API for launch.

Every network operation also invokes a trusted admission callback that re-reads
the registry and terms state. The low-level adapter requires that callback; it
cannot infer approval from a key or model name. Only trusted deployment composition
may supply the callback. Synthetic test admission is confined to explicitly owned
protocol tests and is never inserted as a real approval record.

The adapter uses no endpoint from request or registry data, follows no redirects,
does not read ambient credentials, performs no automatic retry/repair, and never
retains vendor errors in public exceptions. The whole operation is bounded,
including admission and streamed body consumption. Unsupported tool/thinking
content and incomplete streams fail closed. Requested structured output is locally
validated even when the vendor advertises schema constraints; invalid text is
rejected and never becomes a validated output.

The text-only adapter also enforces its closed, source-qualified default-off
thinking model profile. The registry checks the same profile before credential
resolution. A canonical model ID or a registry-supplied qualification flag alone
cannot admit adaptive-default models; the adapter does not send a universal
thinking override.

## Evidence and remaining acceptance

Owned loopback HTTP/SSE and synthetic credentials can demonstrate the production
codec, cancellation, validation and failure boundaries. They cannot establish live
provider conformance, legal/retention eligibility, contractual availability,
production performance or every-vendor capability verification. No live call may
be made until actual project credentials and applicable terms evidence exist.

Tool-call representation is absent from the current provider port. It is
unsupported, not a passing conformance case. Registry conformance records must
identify the exact tested profile and provenance rather than upgrading a protocol
test into a live-provider result. #248, #856 and unmet #320/#321 outcomes stay open.

The Anthropic and OpenAI registry conformance suites now verify this limitation
at the registry boundary. Synthetic structured tool items and streamed tool items
must produce failed probe records and leave the exact model revision unhealthy;
ordinary calls remain denied until a passing text-only probe is recorded. These
tests prove fail-closed handling and diagnostic normalization in the owned
adapter/runtime composition. They do not add tool invocation, prove vendor
behavior, activate either provider, or resolve the live verification, terms,
retention, and availability decisions above.

## Consequences and rollback

Implementation and protocol testing can proceed without fabricating external
approval. Activation remains an explicit, separately verified registry operation.
Revoke the trusted review or disable the connection to stop subsequent admission;
in-flight request cancellation still requires the caller's signal. Reverting or
unregistering the adapter is an ordinary source rollback. Preserve historical
registry and terms evidence. Hosting and Temporal decisions are unchanged.
