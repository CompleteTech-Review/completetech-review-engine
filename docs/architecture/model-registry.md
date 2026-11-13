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
store and invocation path. Registering a record does not implement or approve a
vendor adapter. [ADR 0002](../adr/0002-managed-inference-providers.md) remains
Proposed, and provider terms, conformance and deployment acceptance remain open.

## Identity and version contract

Migration `0026` adds five tenant-scoped tables. Connection and model definitions
are immutable; enablement, connection revocation and model health occupy separate
state rows. Owner-provisioned activation review records form a separate fifth
table, `provider_activation_reviews`. Every reference includes the tenant,
identifier and exact positive
integer version. There is no implicit latest-version selection. Repeating an
identical registration reads back that version; different content at the same
identity is a conflict. A change to an endpoint, vault reference, alias or declared
capability requires a new version.

| Record                | Fields                                                                                                                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Connection definition | `id`, `version`, `providerId`, `endpointOrigin`, `vaultReference`, derived `providerFingerprint`                                                                                                                   |
| Connection state      | `enabled`, `revoked`                                                                                                                                                                                               |
| Model definition      | `id`, `version`, exact `connectionId` and `connectionVersion`, `modelAlias`, `capabilities.streaming`, `capabilities.structuredOutput`, `contextWindow`, `maxOutputTokens`, `promptCompatibility`                  |
| Model state           | `enabled`, health `status`, `checkedAt` and `validUntil`                                                                                                                                                           |
| Activation review     | Review `id`, `tenantId`, exact `connectionId` and `connectionVersion`, `providerFingerprint`, `contractVersion`, `contractSha256`, `documentUrl`, `reviewedBy`, `reviewedAt`, `expiresAt`, `decision`, `revokedAt` |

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
`terms_not_current`. The store selects the newest review by review time and then
review identifier; an older approval is not a fallback when that record fails.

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

The supported operator adapter is credentialless `mock`. Its probe exercises the
actual mock adapter and records a short-lived observation. It is an explicit
offline probe, not evidence of vendor health, live conformance or a scheduled
health service. Production providers without an approved installed adapter and
required credential resolution remain unavailable.

The invocation deadline defaults to five seconds and can be configured from
100 milliseconds to 30 seconds. Requests contain at most 128 messages and one
million bytes of serialized messages; response text is limited to two million
bytes. Output-token limits cannot exceed the registered model's limit. These
bounds do not replace provider-side resource limits or token accounting.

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

Reviews with the same latest `reviewedAt` instant resolve conservatively: rejection
or revocation wins over approval, then the UUID breaks remaining ties. A later
review remains authoritative; timestamps are not silently truncated.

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
| `probe`             | Exercise the supported mock adapter and record the observation.                               |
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
continues to expose only the mock adapter; a separately implemented provider
runtime must be integrated and qualified before any vendor operator is available.

## Remaining acceptance and rollout

The registry schema, runtime and offline mock path do not close the three parent
tasks. Remaining work includes the unrecovered section 9 comparison,
`AllowedModelPool` and `TierMapping`, caller-filtered catalog APIs, delegated model
selection authorization, scheduled provider probes, ordered validated fallbacks,
live adapters and terms records, deployed vault integration and real provider
conformance. A trusted operator health assertion is not a capability probe unless
the actual adapter was exercised and its evidence was recorded.

Before production use, provision and verify the restricted roles, run the real
PostgreSQL tenant-isolation and immutable-version tests, qualify the chosen vault
resolver and adapter, and retain the exact reviewed head, commands and results.
Mocks cannot prove vendor availability, production credential isolation or
deployment durability. No production rollout or live-provider result is asserted
by this document.

Rollback first stops registry callers. Preserve version history and dependent
records before reversing the migration; do not silently discard registry data.
Keep tenant policies enabled while repairing forward. Registry read or commit
failure must remain a failed operation rather than a successful registration or
invocation.
