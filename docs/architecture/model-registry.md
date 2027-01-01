# Versioned model registry runtime

<!-- ctr-key: CTR-E06-F06-T01 -->

This is a bounded replacement engineering contract for
[#327](https://github.com/CompleteTech-Review/completetech-review-engine/issues/327),
[#328](https://github.com/CompleteTech-Review/completetech-review-engine/issues/328)
and
[#329](https://github.com/CompleteTech-Review/completetech-review-engine/issues/329),
tracing to CTR-REQ-005 and CTR-REQ-046. The terms and inference-sourcing boundary
also traces to CTR-REQ-031 and CTR-REQ-047, with non-closing references to
[#325](https://github.com/CompleteTech-Review/completetech-review-engine/issues/325),
[#326](https://github.com/CompleteTech-Review/completetech-review-engine/issues/326)
and
[#856](https://github.com/CompleteTech-Review/completetech-review-engine/issues/856).
The original Product Spec v1.2 section 9
has not been recovered under #236. The fields below are explicit engineering
decisions; they are not a quotation or a claim that every original model-record
field is represented.

`@ctr/db` stores connection and model versions through the
[checked tenant database](tenant-database.md). `@ctr/model-registry` uses those
records to admit an invocation through an explicitly approved
[provider adapter](provider-adapter.md). Its operator command uses the same
store and invocation path. Registering a record does not approve a vendor adapter.
[ADR 0012](../adr/0012-provider-source-activation-boundary.md) accepts a delegated
engineering decision permitting disabled-by-default provider source and protocol
verification. It is not a separate human or legal approval.
[ADR 0002](../adr/0002-managed-inference-providers.md) launch selection and terms
acceptance remain Proposed; #856, live conformance and deployment acceptance
remain open.

## Identity and version contract

Migration `0040` adds five tenant-scoped tables. Connection and model definitions
are immutable; enablement, connection revocation and model health occupy separate
state rows. Owner-provisioned activation review records form a separate fifth
table, `provider_activation_reviews`. Every reference includes the tenant,
identifier and exact positive
integer version. There is no implicit latest-version selection. Repeating an
identical registration reads back that version; different content at the same
identity is a conflict. Concurrent first registration handles both the primary
identity and its generated provider-fingerprint uniqueness constraint, then
compares the complete stored definition before returning. A change to an endpoint, vault reference, alias or declared
capability requires a new version.

| Record                | Fields                                                                                                                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Connection definition | `id`, `version`, `providerId`, `endpointOrigin`, `vaultReference`, derived `providerFingerprint`                                                                                                                   |
| Connection state      | `enabled`, `revoked`                                                                                                                                                                                               |
| Model definition      | `id`, `version`, exact `connectionId` and `connectionVersion`, `modelAlias`, `capabilities.streaming`, `capabilities.structuredOutput`, `contextWindow`, `maxOutputTokens`, `promptCompatibility`                  |
| Model state           | `enabled`, health `status`, `checkedAt` and `validUntil`                                                                                                                                                           |
| Activation review     | Review `id`, `tenantId`, exact `connectionId` and `connectionVersion`, `providerFingerprint`, `contractVersion`, `contractSha256`, `documentUrl`, `reviewedBy`, `reviewedAt`, `expiresAt`, `decision`, `revokedAt` |

Statement-level guards reject TRUNCATE on all five registry tables, including by the owner.
Equal-time health observations resolve in favor of unhealthy; a newer observation can
restore health.

The [PostgreSQL registry tests](../../packages/db/test/model-registry.test.ts)
exercise two versions of the same model and connection in one tenant. They read
each model by its exact version after both exist and check the connection version,
alias, capabilities, context and output limits, prompt compatibility, enablement
and health. The operator can update the state of one version independently.
Both selections have no activation review. This scenario checks version
selection and isolation of the listed fields. Comparison with the original
section 9 remains open under #328 and #236.

### Bounded field evidence

The following maps the reconstructed model-record categories to existing storage
and readback. It is evidence for the replacement contract, not a comparison with
the missing original text.

| Category              | Persisted fields in migration `0040`                                                                                                                                             | Readback in `@ctr/db`                                                                 |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Identity              | Model `tenant_id`, `id`, `version`, `connection_id`, `connection_version`, `model_alias`; connection `provider_id`, `endpoint_origin`, `vault_reference`, `provider_fingerprint` | `RegistryModelRecord` and `RegistryConnectionRecord`; tenant is the transaction scope |
| Capabilities          | Model `streaming`, `structured_output`                                                                                                                                           | `capabilities.streaming`, `capabilities.structuredOutput`                             |
| Constraints           | Model `context_window`, `max_output_tokens`                                                                                                                                      | `contextWindow`, `maxOutputTokens`                                                    |
| Health and enablement | Model state `enabled`, `health_status`, `checked_at`, `valid_until`; connection state `enabled`, `revoked`                                                                       | `enabled`, `health`; connection `enabled`, `revoked`                                  |
| Prompt compatibility  | Model `prompt_compatibility`                                                                                                                                                     | `promptCompatibility`                                                                 |
| Versioning            | Tenant, ID and positive version keys; exact connection-version foreign key; immutable definition triggers                                                                        | Exact-version `getSelection`; state is separate and mutable per version               |

The service-free serialization test checks model readback; the restricted-role
PostgreSQL test checks persistence and independent selection of two versions.
Neither proves that every field in the original §9 is present. The owner must
recover or authorize the original specification under #236 and compare it with
this mapping before that acceptance criterion can be established.

New connections and models are disabled. Model health starts as `unknown` with no
timestamps. Enabling a record does not establish health. Revocation is distinct
from a reversible disable; use a new connection version after revocation.

The replacement provider identities are `mock`, `openai` and `anthropic`, with
fixed origins `mock://local`, `https://api.openai.com` and
`https://api.anthropic.com`. An origin carries no path, query, credentials or
alternate port. These names permit registry metadata, not production routing or
terms approval. The fingerprint is `sha256:` followed by the SHA-256 hex digest of
`ctr-independent-provider/v1:` plus the provider identifier. The database derives
it; a registration cannot supply its own fingerprint. Models, endpoint aliases
and accounts belonging to one provider share this identity. Different model names
or account credentials do not establish independent providers. A fingerprint does
not prove deployment ownership, model independence or cross-vendor evaluation.

Only an opaque `vault://` reference is stored. The suffix is one to 200 characters
from ASCII letters, digits, `.`, `_`, `/` and `-`, starting with a letter or digit.
An API key, bearer token, populated environment value or credential-bearing URL is
not a reference. Keep credential material in the approved secret manager; the
runtime receives it only through the configured resolver.

Aliases contain one to 200 characters without surrounding whitespace or control
characters. `contextWindow` is one to 10,000,000 tokens; `maxOutputTokens` is one
to 1,000,000 and cannot exceed that window. These are declared constraints, not a
claim that input tokens have been counted by a vendor tokenizer. Prompt
compatibility is explicitly `ctr-review/v1` or `plain-text/v1`.

## Invocation admission

The runtime selects an exact tenant-bound model version and connection, then
checks enablement, revocation, fingerprint, prompt compatibility, requested
capabilities, health and the applicable activation review before resolving
credentials. A healthy observation must still be valid; its validity interval is
at most five minutes. `unknown`,
`unhealthy`, absent and expired observations do not authorize invocation.

An approved adapter binding is deployment configuration, not a name supplied by
an untrusted request. It must match the recorded provider and endpoint. Adapter
capabilities must support the admitted operation. The model alias comes from the
record rather than a caller override. The runtime rechecks the stored selection
after credential resolution and before dispatch, so revocation or a disable during
that resolution cannot silently proceed from the earlier read.

For a non-mock provider, `ApprovedRegistryProvider.activationContract` pins the
contract version and SHA-256 digest in trusted deployment configuration. Neither
request input nor a registry connection can select this contract. The persisted
review must match the trusted tenant, exact connection version, derived provider
fingerprint and pinned contract identity. Its decision must be `approved`, its
review time must not be in the future, its expiry must still be in the future,
and its validity interval cannot exceed 90 days. A missing, rejected, revoked,
expired, future-dated or mismatched review rejects admission with
`terms_not_current`. The store selects the newest review by review time; rejection
or revocation wins a tie before the review identifier breaks remaining ties. An
older approval is not a fallback when the selected record fails.

The store is reloaded and the immutable definition and authority checked immediately
before credential resolution. This does not make database state atomic with an
independent vault; post-resolution and per-network-request checks remain necessary.
These checks precede both credential resolution and adapter construction. The
runtime repeats them after resolution and before invocation. It also supplies
`RegistryProviderCallContext.authorize` to the trusted adapter factory. A network
adapter must call that hook immediately before each network request, including
retries; the hook reloads current registry state and review evidence. A retained
initial approval is not permission to skip the hook on a later attempt.

The runtime also calls the existing `checkConnectorTermsForEnablement` preflight.
Managed API providers remain classified as `managed`; they are not relabeled as
subscription connectors to force that subscription-specific guard to apply. The
persisted managed-provider activation review is an additional required gate,
separate from the subscription terms preflight. Passing either check does not
supply missing live credentials or prove provider conformance.

Admission is a point-in-time check. A later revocation does not retroactively
cancel an external call already dispatched. Cancellation and deadlines bound the
runtime's own wait and are forwarded to the adapter and credential resolver;
remote side effects still depend on those implementations honoring cancellation.
No failed, cancelled or incomplete call is reported as successful model output.
Errors use fixed classifications rather than copying driver, resolver or provider
diagnostics, which can contain credentials, prompts or responses. Operator result
output is intended data; store it with the same access controls as review content.

The default operator adapter is credentialless `mock`. Its fixed local probe
exercises the actual mock adapter and records a short-lived observation. It is an
offline probe, not evidence of vendor health, live conformance or a scheduled
health service. The optional Anthropic composition below provides the managed
adapter path; its existence does not provide the required review or credential.

The generic registry invocation deadline defaults to five seconds when omitted
and can be configured as an integer from 100 milliseconds to 30 seconds. Explicit
`null`, non-finite numbers and fractional values are invalid configuration. The Anthropic composition selects
a 30-second registry deadline; each adapter operation retains its five-second
deadline, including admission, response and stream consumption. Requests contain
at most 128 messages and one million bytes of serialized messages; response text
is limited to two million bytes. Message roles and content are snapshotted as
primitives, with aggregate content checked before JSON serialization and the exact
serialized byte cap checked afterward. The adapter can impose tighter wire limits.
An omitted output-token limit uses the registered model's limit. An explicit
limit must be a positive integer no larger than that limit; `null` is invalid
rather than an instruction to use the default. These bounds do not replace
provider-side resource limits or token accounting.

## Operator trust boundary

The command runs only for a trusted administrator or an equivalently authorized
service. A tenant UUID on its command line is trusted operator input, not an
authentication mechanism. Do not expose the command, store methods, health writer
or database URL as an unprotected HTTP endpoint. A public administrative API still
needs verified identity, current grants and its own authorization integration.

Set `REGISTRY_DATABASE_URL` to a dedicated restricted tenant-service credential;
there is no migration-credential fallback. `REGISTRY_DATABASE_SCHEMA` optionally
selects the administrator-configured schema. The checked factory rejects unsafe
roles and sets tenant context for every transaction. Each new table has forced
RLS and the restrictive `ctr_tenant_guard` policy. Composite references prevent
cross-tenant connection/model links.

Provision separate credentials for administrative mutation and ordinary registry
readers. Grant only the operations that each caller requires on the connection,
model and state tables, plus the schema/function access required by the checked
factory. Runtime services and registry administrators receive only `SELECT` on
`provider_activation_reviews`. Do not grant table ownership, `TRUNCATE`,
`TRIGGER`, schema creation or a blanket `GRANT
ALL`. Runtime selection needs reads; registration and state mutation belong to
the privileged operator boundary. RLS constrains tenant access; it does not make
an arbitrary caller an administrator or protect against deliberately hostile
trusted SQL changing its own tenant setting.

## Activation review authority

Activation reviews are provisioned through a separate owner-controlled deployment
process, using actual review evidence. The table starts empty; the migration,
registry store and operator command create no approvals. There is no approval
command or public approval API. An invoker trigger permits review writes only
from the actual table owner or a PostgreSQL superuser. Ordinary registry and
service roles cannot approve activation even if they accidentally receive table
or individual-column mutation grants. Forced tenant RLS remains in effect on the
table; an owner-controlled maintenance process must also satisfy its applicable
tenant context requirements.

The record pins the reviewed contract version and SHA-256 identity, HTTPS evidence
document URL, reviewer identifier, decision, review time and expiry. These fields
are immutable. The authority can set `revokedAt` once; it cannot delete the record,
clear a revocation, change its timestamp or rewrite its decision. Superseding
review requires a new record, preserving the earlier evidence. The stored URL and
identity fields are references to the owner's evidence; their presence alone is
not proof that a document was recovered, that a reviewer approved it or that a
remote document was fetched and verified by this runtime.

Synthetic activation rows belong only in isolated tests and must be labeled as
synthetic evidence in test reports. They do not constitute real legal, provider
or human approval and must not be seeded into a production deployment. No actual
provider approval or terms-review completion is claimed here. ADR 0002 remains
Proposed and #856 remains open; authorization to implement adapter source does not
authorize live provider activation or settle launch-provider selection.
The first actual terms-review records for launch providers remain unmet under
#326; an empty evidence schema or a synthetic fixture does not satisfy them.

Review timestamps retain their declared precision; they are not silently
truncated to manufacture a tie or fresh approval.

## Managed Anthropic composition

`createAnthropicRegistryRuntime` composes the persisted store, activation gate,
mounted-credential resolver and `AnthropicProviderAdapter`. The adapter uses the
fixed first-party Anthropic Messages origin, follows no redirects, reads no
ambient credentials and performs no automatic retry or repair. Its commercial
API-key path does not implement a subscription runtime. The configured model
identifier must match the serving identifier returned by the provider; a mutable
alias is not silently treated as a pinned model.

For operator `probe` and `invoke`, trusted deployment configuration chooses the
mode and pins the credential mapping:

| Variable                              | Meaning                                                                                        |
| ------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `REGISTRY_PROVIDER_MODE`              | `mock` by default; `anthropic` selects the managed composition. Other values are rejected.     |
| `REGISTRY_ANTHROPIC_CONTRACT_VERSION` | Trusted activation-contract version that must match the owner-provisioned review.              |
| `REGISTRY_ANTHROPIC_CONTRACT_SHA256`  | Trusted `sha256:` contract digest that must match that review.                                 |
| `REGISTRY_CREDENTIAL_REFERENCE`       | One approved opaque reference; it must equal the connection version's stored `vaultReference`. |
| `REGISTRY_CREDENTIAL_FILE`            | One absolute trusted mounted-file path supplying that reference's credential.                  |

These variables do not create an approval, select a new endpoint or authorize a
tenant. They do not contain the key itself. The resolver is lazy: construction
validates configuration but does not open the key file. Registry and terms
admission must succeed before the runtime calls it.

The managed composition also uses the provider package's closed
`getAnthropicTextModelProfile` policy before resolving a credential or constructing
the adapter. Registry aliases, caller flags and synthetic health observations do
not qualify an unsupported model. The policy identifies supported text-only,
default-off thinking profiles; it does not attest current vendor availability,
live conformance or terms approval.

The resolver opens only the configured path, uses nonblocking and no-follow flags
for the final path component, and accepts a regular file owned by the current
process UID with permission bits `0400` or `0600`. The file is at most 4,096 bytes.
Its contents must be valid UTF-8 containing a printable ASCII key between eight
and 4,096 characters; a single final LF or CRLF may be removed. A different reference,
symlink at the final component, FIFO, wrong owner, broader permissions, invalid
encoding or oversized content fails with a fixed credential error. These checks
are a local mounted-file injection contract, not proof that an external vault,
production secret manager or production rotation process was exercised.

### Managed capability probe

`RegistryRuntime.probe` deliberately skips only the requirement for a previous
healthy observation, so it can bootstrap unknown or expired health. It still
requires the enabled exact model and connection versions, matching identity and
current activation review before credential resolution, adapter construction and
each network operation. The selected model must declare streaming and structured
output and allow at least 64 output tokens.

The explicit `ctr-provider-text-json/v1` profile checks invalid-request and
pre-cancel rejection, then performs a structured invocation and a stream that
must complete. For a real provider, the latter two operations are potentially
billable requests. Construction, imports and ordinary invocation do not run the
probe automatically. The receipt records provider, model, time, checks, usage and
`evidence: "adapter-invocation"`. Tool calls are explicitly unsupported;
`live_error_conditions`, `cache_hit`, `terms_eligibility` and `retention` remain
listed as `notExercised`. The receipt does not identify a loopback transport as a
live vendor or claim that every capability was verified.

The runtime records five-minute healthy state only after the entire profile
succeeds. On profile failure it attempts to record unhealthy state and returns
failure; cancellation and admission failure before the profile do not manufacture
a new health result. Each recorded probe atomically stores its
[receipt](model-probe-receipts.md) with the health update. A successful probe
returns a `receiptId`. Failure to store either record fails the operation.
Managed operator output is
`{mode: "managed", provider: "anthropic", receipt}` for a probe and
`{mode: "managed", provider: "anthropic", response}` for invocation. It does not
emit `liveProvider: true` as an inferred attestation. Retain actual transport and
service evidence separately from this receipt.

Programmatic invocation and probe failures retain only the shared provider error
kind, its derived retryability and an optional integer HTTP status from 100–599.
The immutable `providerFailure` field excludes raw provider messages, response
bodies, credentials and causes. The privileged CLI continues to print a fixed
failure message rather than serializing this internal classification.

## Operator commands

Run the operator from a trusted shell with the database configuration supplied
through the approved credential mechanism:

```bash
pnpm --filter @ctr/model-registry operator <command> <trusted-tenant-uuid> <input-json-file>
```

The input file contains metadata or the intended invocation, never a database
password or a provider credential. Keep invocation inputs and outputs private;
they can contain review source content. Connection and model identifiers are
UUIDs chosen by the authorized operator, and versions are explicit integers.
The CLI accepts a regular JSON file of at most 65,536 bytes; it does not read
an unbounded stream or substitute the general `DATABASE_URL` when its dedicated
configuration is missing. An error exits nonzero with a fixed diagnostic;
SIGINT and SIGTERM use exit codes 130 and 143. Treat the exit status as part of
the result rather than parsing stdout alone.

| Command             | Operation                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------- |
| `connection`        | Register and read back an immutable connection definition.                                    |
| `model`             | Register and read back an immutable model definition referencing an exact connection version. |
| `enable-connection` | Set a connection version's reversible enablement state.                                       |
| `enable-model`      | Set a model version's reversible enablement state.                                            |
| `revoke`            | Permanently revoke one connection version.                                                    |
| `read`              | Read an exact model version with its connection and current state.                            |
| `probe`             | Exercise the configured adapter's supported probe and record the observation.                 |
| `invoke`            | Load and recheck the approved selection, then invoke the adapter.                             |

A connection registration file has this shape:

```json
{
  "id": "92f0e25c-2e86-4d0a-b47a-0622a3d98af1",
  "version": 1,
  "providerId": "mock",
  "endpointOrigin": "mock://local",
  "vaultReference": "vault://local/mock"
}
```

A model registration referencing that connection can use:

```json
{
  "id": "f459b8cd-70d3-4ef6-95ac-2cec37af8032",
  "version": 1,
  "connectionId": "92f0e25c-2e86-4d0a-b47a-0622a3d98af1",
  "connectionVersion": 1,
  "modelAlias": "local-review",
  "capabilities": { "streaming": true, "structuredOutput": true },
  "contextWindow": 8192,
  "maxOutputTokens": 1024,
  "promptCompatibility": "plain-text/v1"
}
```

For `enable-connection` or `enable-model`, pass that version's `id`, `version`
and `enabled` boolean. `revoke` takes a connection `id` and `version`.
For `read` and `probe`, identify the model rather than the connection:

```json
{
  "modelId": "f459b8cd-70d3-4ef6-95ac-2cec37af8032",
  "modelVersion": 1
}
```

An `invoke` input wraps that reference and a plain-text request:

```json
{
  "reference": {
    "modelId": "f459b8cd-70d3-4ef6-95ac-2cec37af8032",
    "modelVersion": 1
  },
  "request": {
    "messages": [{ "role": "user", "content": "Exercise the local registry path." }],
    "promptCompatibility": "plain-text/v1",
    "maxOutputTokens": 128
  }
}
```

The CLI does not deserialize a JSON schema into a structured-output validator;
typed callers supply supported schemas through the provider port. The CLI's mock
invocation returns deterministic text with `mode: "mock"` and
`liveProvider: false`, rather than claiming live inference. The probe likewise
returns these mode markers. Its fixed request exercises the mock adapter before
the store records a five-minute observation; it can bootstrap an initially
`unknown` health state.

Registration alone cannot produce a successful invocation: enable the selected
connection and model versions, then establish a current supported probe result.
The mock adapter does not read a credential from `vault://local/mock`; that
reference does not claim that a production vault was contacted.
The credentialless mock path does not require a managed-provider activation
review. It cannot be used to bypass the non-mock gate. This registry operator
defaults to the mock adapter. Selecting `anthropic` requires the trusted managed
configuration and actual owner-provisioned evidence described above; it does not
turn the mock examples into a live-provider acceptance record.

## Remaining acceptance and rollout

The registry schema, runtime, managed composition source and offline mock path do
not close the three parent tasks. Remaining work includes the unrecovered section 9 comparison,
production pool/tier policy and authorization, caller-filtered catalog APIs, delegated model
selection authorization, deployed scheduled provider probes and integrated fallback selection,
additional provider implementations, actual terms records, deployed vault
integration and real provider conformance. A trusted operator health assertion is not a capability probe unless
the actual adapter was exercised and its evidence was recorded.

Before production use, provision and verify the restricted roles, run the real
PostgreSQL tenant-isolation and immutable-version tests, qualify the chosen vault
resolver and adapter, and retain the exact reviewed head, commands and results.
Mocks and test-only loopback harnesses cannot prove vendor availability,
production credential isolation or deployment durability. Authored PostgreSQL and
loopback harnesses are not execution evidence until their actual commands and
results are recorded. No production rollout, actual provider approval, key-file
deployment or live-provider result is asserted by this document.

Rollback first stops registry callers. Preserve version history and dependent
records before reversing the migration; do not silently discard registry data.
Keep tenant policies enabled while repairing forward. Registry read or commit
failure must remain a failed operation rather than a successful registration or
invocation.

## Pool and tier metadata (provisional migration 0042)

Immutable pool versions contain 1–128 ordered, distinct exact model versions.
A mapping version stores one opaque bounded tier key and an exact pool version.
There is no established model-tier label contract in this repository: billing
plan tiers and evidence tiers describe different domains. The engineering choice
is therefore opaque keys, with no ordering, quality, selection or approval meaning.
The ordered membership is provenance, not fallback order. Both definitions are
trusted server metadata; they confer no enablement, approval, routing or invocation
authority. Model and connection state, health, activation reviews and runtime
gates remain independently required. There is no implicit latest version.

The owner inverse refuses retained data and requires stopping callers and preserving
records first. Migration number 0042 is provisional pending acceptance of 0041.
The original Product Spec section 9 remains unrecovered; this bounded schema cannot
assert full issue 327 acceptance or substitute for the missing contract.

### Tier mapping readback and remaining scope (Refs #335)

`getTierMapping` reads one explicit mapping version and its ordered exact pool
members under the checked tenant transaction. It returns null for an absent
version. The five requested labels can be stored as opaque keys; existing
immutable mappings and pool members retain their version history. This readback
is metadata, not an approval, model selection, or invocation authorization.

Issue #335 remains incomplete: the schema does not identify organization,
repository or agent scope, establish the five effective assignments, or record
an actor and audited change for a mapping. A pool member need not be enabled or
approved. The owner must establish the applicable scope, inheritance and approval
policy and actual approved assignments; engineering must integrate those decisions
with authorized, atomic audit recording and validation. No live approval or
production assignment is asserted. The original sections 9, 10 and 26 remain
unrecovered; comparison requires the owner to provide or authorize the source.

## Unregistered catalog source seam (Refs #330, #287, #328)

The server-only catalog seam remains unregistered in application composition. A
separate Fastify registrar is exercised only by a local contract-test app. It
requires the existing protected session hook and an injected authority that binds
the verified tenant and actor to current exact-version grants. The authority holds
its grant lock across the final catalog read and allow audit, serializing that
decision with revocation; a failed read is withheld and a committed denial audit is
required before a denial response. Trusted composition supplies an explicit
exact-version permitted subset, reviewed capability labels and a committed audit
confirmation. It validates tenant
and actor binding, exact subset completeness, bounded records and decision expiry;
errors are fixed and return no port diagnostics. Timeouts and aborts bound the
caller wait, while a concurrency slot remains occupied until underlying port work
settles. Ports must honor cancellation and bound their own resource use. A legitimate
explicit empty permitted subset can return empty after audit; unavailable authority
cannot. The registrar sets `Cache-Control: no-store`, returns only bounded catalog
fields, and relies on the catalog's shared concurrency and cancellation bounds.
Its authority contract requires allow and deny audits to commit before results or
denials are returned. The synthetic authority used by local tests demonstrates the
contract only; it is not a production grant store, lock or RBAC policy. The route
is not added to `buildApp` or production composition. Production policy, durable
grant locking, deployment integration and independent review remain necessary for
issue #330 acceptance.

### Catalog authorization evidence and open work

The seam and local route tests use synthetic trusted decisions, not the RBAC matrix
or database grants. They exercise the following cases:

| Synthetic decision or metadata                                                               | Seam outcome                                      | Evidence                                                                         |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------- |
| Verified actor, matching tenant and exact permitted model version                            | Returns bounded metadata after audit confirmation | `model-registry-catalog.test.ts`: exact model version and tenant                 |
| No permitted models                                                                          | Returns an empty list after audit confirmation    | `model-registry-catalog.test.ts`: explicit audited empty subset                  |
| Metadata for another version or tenant, or duplicate grants                                  | Fails closed before catalog audit                 | `model-registry-catalog.test.ts`: exact model version and tenant                 |
| Authority or audit unavailable, or decision expires                                          | Fails closed                                      | `model-registry-catalog.test.ts`: authority and committed audit; decision expiry |
| Different verified actors, revocation before/during the read, empty grants, or audit failure | Caller-bound result or withheld response          | `model-registry-route.test.ts`: local HTTP contract                              |

The security and authorization owner must define the role-to-action policy and
model-use grant rules; no role in the current catalog implies model permission.
The injected authority contract is locally testable, but its production
implementation must connect verified HTTP identity to tenant-bound, current
exact-version grants, serialize catalog reads against revocation and expiry, and
commit allow and deny audits before registering the route. Database and deployed
identity behavior require their own integration evidence; local tests establish
neither the production grant matrix nor durable serialization.

## Explicit fallback-list validation (Refs #329)

`validateFallbackList` accepts an explicitly ordered list of exact model references
and a caller-supplied snapshot of existing versions for the same tenant. It checks
reference shape, exact membership and duplicate identities, and returns an immutable
copy in caller order. An empty list is valid. The caller is responsible for supplying
an accurate tenant-bound snapshot; this pure function does not query the registry or
establish current existence, permissions, health, activation or suitability. Pool
membership order is provenance and must not be used to infer fallback order. This
validator does not select or invoke a model. Actual fallback selection remains open.

## Process-local probe schedule (Refs #329)

`createProbeSchedule` runs an explicit, trusted list of tenant and exact model-version
targets immediately and then after a configured interval following each completed
cycle. At construction it reads each option and target field once and uses the same
validated tenant and model versions for every cycle. It runs targets serially,
isolates failures, prevents overlapping cycles, and
accepts at most 128 distinct targets. Stop aborts the active probe, awaits it, and
prevents further calls. The probe must honor cancellation and enforce admission; bind
it using `RegistryRuntime.probeWithCompletion` so its existing activation, credential,
and health recording checks apply, and wait for completion even when the bounded result
rejects:

```ts
probe: async (tenantId, reference, signal) => {
  const { result, completion } = runtime.probeWithCompletion(tenantId, reference, signal);
  try {
    await result;
  } finally {
    await completion;
  }
},
```

The result retains the ordinary runtime deadline. Completion waits for queued database
checkouts (including failed connections, pending DNS and authentication), outstanding statements,
discarded clients to close, pending adapter calls and iterator closure. If a store
cleanup rejects, completion reports `unavailable` after all registered work settles.
A custom registry store that settles early must report its
pending work through the completion tracker supplied to selection reads and probe
receipt writes.

Ordinary operator probes retain the configured fetch dispatcher. For tracked calls,
the Anthropic and OpenAI adapters can account for dedicated direct connections only.
They allow an unmodified default direct `Agent` (including Node's built-in default
when initialized before the transport loads), and reject before sending if a non-default
or modified global dispatcher is installed (including Node's environment proxy or a
custom agent/dispatcher), if the dispatcher or its prototype dispatch methods change or
cannot be verified, or if a request supplies its own
dispatcher. Deployments requiring a proxy must supply an adapter that tracks work
through that route.
The built-in adapters report pending DNS, socket closure, admission and response-body
cleanup through `ProviderCallOptions.trackCompletion`. These promises resolve once the
work settles and expose no response data or cleanup errors. Custom adapters must either
settle that work before the adapter call settles or register its promises through this
callback.
Failed probes do not create synthetic health evidence.

This is an opt-in process-local seam, not a deployed or durable schedule. The trusted
deployment must select tenant-bound targets and cadence, ensure one scheduler across
replicas, monitor failures, and wire lifecycle and the real runtime. A stalled probe
that ignores cancellation stalls the cycle and stop. Restarts lose the schedule, and
no provider has been contacted by these tests. Production activation and live probe
evidence remain subject to ADR-0012.

## Optional connection-test HTTP boundary

`POST /provider-connections/test` is registered only when trusted server
composition supplies `providerConnectionTest`. It takes `x-tenant-id` and an
exact `{ "modelId": "<uuid>", "modelVersion": 1 }` body. The existing session
and audit gate runs first. The deployment's dedicated authorization port must
verify current identity, CSRF protection and the caller's explicit permission
for that tenant and model; a session alone is insufficient. The route commits the
dedicated allow or deny through the shared tenant audit before probing. Its probe port must
call the tenant-scoped `RegistryRuntime.probeForConnectionTest`, preserving the registry, endpoint,
credential and terms gates above. Neither port may be chosen by the request.
The route limits concurrency and duration and returns only `status: passed` or a
fixed error, never provider receipts or diagnostics. Passing means the selected
adapter's bounded profile passed, not that legal terms or live vendor conformance
are established. A timed-out request can still have an in-flight remote operation;
the slot remains occupied until underlying work settles. Ports must honor cancellation
and the probe port must return the registry's cleanup-tracking promise.

No production composition or connection-management grant is provided here.
An owner must establish the permission policy and deployment must implement the
authorization and registry wiring before enabling this route. Customer vault
integration remains separate work. Existing mock and synthetic tests do not
establish live provider behavior.

## Adapter response validation

The registry snapshots the adapter's response fields and token counts before checking
them. For a structured request it parses and validates that same text against the
admitted schema, ignoring any adapter-supplied parsed value. Invalid output is rejected
without a repair request. This protects structured registry invocations from an adapter
changing its response after validation; it does not give plain-text or streaming modes
an application semantic schema. Universal model-output schema coverage remains open.

### Explicit alias and capability validation (Refs #337)

`validateModelAliases` checks a caller-supplied list of alias requirements against
an explicit snapshot of available aliases and their model capability profiles.
It rejects missing aliases, missing named capabilities, duplicate aliases, and
malformed or ambiguous input. Its immutable result contains only alias and model
names. An empty requirement list is valid; the caller must derive the complete
requirements for the workflow. The function does not select from pools or infer
fallback order. It has no side effects and does not authorize model use.

The snapshot must be obtained by trusted code for the authenticated tenant and
actual workflow, and kept current through activation. Existing tier mapping
readback is metadata, not such a snapshot or an authorization decision. There is
no workflow activation integration or effective organization/repository/agent
mapping policy in this repository, so this function alone does not block real
activation. Engineering must integrate it into an authorized, atomic activation
boundary and recheck changes to availability, and the owner must establish the
missing mapping and approval policy described above. Registry invocation gates,
including current provider reviews, remain independently required. Original spec
sections 9, 10 and 26 remain unavailable for comparison.

### Independence of candidate pools (Refs #647)

The existing independent-vote validator checks one resolved selection. The offline
`validateIndependentPools` also checks all possible combinations of the supplied
voting-tier candidates, including fallbacks: canonical model identities cannot
appear in different voting tiers, and provider fingerprints cannot overlap across
an explicitly required vendor-independent pair. It rejects missing tiers, empty
pools and malformed candidates. Multiple revisions within one tier are allowed.
The caller must supply the complete voting tiers, all selectable candidates, canonical
identities and provider fingerprints from trusted tenant-bound registry data, and the
applicable vendor-pair policy. An empty pair list asserts no vendor requirements.
This calculation neither establishes those facts nor authorizes or saves an edit.

The existing immutable registry and pool stores, tier readback and single-selection
validator met parts of the groundwork before this change; neither issue criterion was
met for dashboard administration. The dashboard has no authorized registry or mapping
edit path that applies this validator. Its implementer must validate the complete
resulting configuration against current trusted data in the same serialized boundary
as the change, including concurrent edits and revocations. The implementer must also
atomically record actor, tenant and change in durable audit history, and test denial,
audit failure and concurrency against the real store. The owner must decide scope,
inheritance, approval and admin permission policy. Until that work is complete, neither
independence validation of edits nor auditing of changes is established. The original
section 19 and its figures are unavailable for comparison.

## Provider connection dashboard preview (Refs #648)

The dashboard preview contains a simulated connection test with fixed result text
and no credential input or display. It does not read, create, edit, delete or test
real connections. The existing optional test route already emits only fixed results
and rejects extra request fields; it is not wired to the dashboard or production.
The preview does not establish either acceptance criterion for real connections.

The owner must establish connection-management permissions. Engineering must build
and authorize tenant-bound management and test integration, keep credentials in the
trusted gateway, ensure all displayed data and failures are sanitized, and verify
allow and deny paths, revocation and failure handling. Deployment must provide the
trusted authorization, audit and registry wiring described above. Live provider and
vault behavior require separate integration evidence and approved activation.

### Persisted fallback order and runtime probe binding (Refs #329)

`createModelFallbackStore` stores immutable, versioned explicit fallback lists
separately from pool membership. Each list contains 1–128 distinct exact model
versions from the same tenant, in explicit order. Registration is atomic and
idempotent for identical definitions; a conflicting retry fails. Tenant-scoped
foreign keys, forced row-level security and deferred completeness checks protect the
stored definitions. Reading a definition or assigning a one-based position with
`effectiveFallbackPriorities` grants no permission to invoke a model. The priority
is only the position in this explicit list, not a policy for combining other priority
sources. The pure validator still accepts an empty list; persistence requires at
least one member.

`createRuntimeProbeSchedule` binds the existing process-local schedule to
`RegistryRuntime.probeWithCompletion`, including its admission checks and cleanup
tracking. This binding is opt-in: it does not create durable jobs, elect a leader,
select targets or start a service. Production still needs an authorized deployment,
durable scheduling and provider configuration. Persisted lists are not yet connected
to gateway selection or authorization. The PostgreSQL integration test requires the
database CI fixture; no live provider was contacted.
