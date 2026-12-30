# Workflow document contract v1

This is a **replacement engineering contract**, authored for #441 and traced to
CTR-E13-F02-T02, CTR-REQ-004 and CTR-REQ-045. Original Product Spec v1.2 §14 is
unavailable (#236). This document does not claim to reproduce it or establish
coverage of its unseen contents. The fourteen node type names come from the
existing `0018_workflow_schema.sql` migration. The configuration fields and bounds
below are new explicit decisions, not quotations from that specification.

The [JSON Schema](../schemas/workflow-document-v1.schema.json) and
[complete example](../examples/workflow-document-v1.json) are published together.
The example exercises every node type. It is fixture data, not an executable
production workflow, a provider capability record, or evidence of deployment.
The existing [storage contract](workflow-schema.md) remains a separate persistence
boundary; this parser is not yet connected to database writes or execution.

## Parsing and validation

A document has `schemaVersion: 1`, a kebab-case `key`, integer `version` from 1 to
2,147,483,647 (the existing PostgreSQL integer range), and 2–128 `nodes`. Each node
has `id`, `type`, `dependsOn` and `config`. Unknown
fields are rejected at every level. Keys contain 1–63 characters. Strings used for
model identifiers/revisions contain 1–128 characters. Versions, token/cost limits
and durations must be finite safe integers within their documented bounds.

JSON and YAML represent the same data contract. YAML loaders must reject duplicate
mapping keys, custom tags, merge keys and aliases, enforce an input-byte limit,
and produce only JSON-compatible values before calling the validator. This package
accepts parsed data and does not provide a YAML loader or HTTP body parser.

```typescript
import { WorkflowDocumentSchema } from '@ctr/core';

const document = WorkflowDocumentSchema.parse(parsedJsonOrYaml);
```

The generated JSON Schema validates **structure only**. Always run
`WorkflowDocumentSchema` as well to validate graph relationships. The shape-only
`WorkflowDocumentShapeSchema` is exposed for schema tooling, not admission.
Neither schema authorizes access, verifies registry references, reserves funds,
executes nodes or determines whether a review passes.

A minimal YAML representation is:

```yaml
schemaVersion: 1
key: minimal-review
version: 1
nodes:
  - id: start
    type: trigger
    dependsOn: []
    config:
      event: pull_request
  - id: end
    type: finish
    dependsOn: [start]
    config: {}
```

The minimal example proves shape and graph validity only. It performs no review;
an executor must not interpret reaching `finish` as an approval or successful
required work. Execution status and publication remain separate contracts.

## Node configuration

Every listed configuration field is required. No other fields are accepted.
`work limits` means `timeoutMs` (1–3,600,000) and `maxCostMicrousd` (1 through
`Number.MAX_SAFE_INTEGER`, in micro-US dollars). These positive per-node ceilings
do not replace tighter organization or run caps. Manifest versions use `x.y.z`.

| Type                | Configuration                                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `trigger`           | `event: pull_request`                                                                                                             |
| `routing`           | `preset`: registry key                                                                                                            |
| `shared_scanner`    | `scanner`: registry key; work limits                                                                                              |
| `specialist_agent`  | `agent`: registry key; `manifestVersion`; work limits                                                                             |
| `model_turn`        | `provider`: registry key; `model`; `modelRevision`; `context: fresh` or `continued`; `maxOutputTokens` (1–1,000,000); work limits |
| `context_transform` | `transform: redact` or `truncate`; `maxCharacters` (1–1,000,000 UTF-16 code units)                                                |
| `parallel_branch`   | `maxConcurrency` (1–32)                                                                                                           |
| `consensus`         | `strategy: all` or `majority`                                                                                                     |
| `arbitrator`        | `agent`: registry key; `manifestVersion`; work limits                                                                             |
| `budget`            | `maxCostMicrousd`; `exhaustion: stop_optional` or `stop_run`                                                                      |
| `human`             | `requiredRole`: an existing core role key; `timeoutMs` (1–604,800,000)                                                            |
| `publisher`         | `channel: github`; `mode: dry_run` or `live`; `timeoutMs` (1–3,600,000)                                                           |
| `re_review`         | `maxIterations` (1–3); `scope: changed_files` or `affected_agents`; work limits                                                   |
| `finish`            | Empty object                                                                                                                      |

A `parallel_branch` is a fan-out control point: subsequent nodes depend on it;
`consensus` joins at least two distinct predecessors. `re_review` represents a
bounded operation within a node, not a back-edge in the outer graph. An interpreter
must define and enforce these execution semantics before using the document.

## Graph and context invariants

- Node IDs are unique. Every dependency names a node in this document, without
  duplicates or self-reference. Array order has no scheduling meaning.
- Exactly one `trigger` and one `finish` exist. Only the trigger has no dependencies.
- The graph is acyclic. Every node is an ancestor of `finish`; no work may be
  detached from completion. Consequently every node is reachable from the trigger.
- A continued model turn has exactly one predecessor, itself a model turn with
  the same provider, model and model revision. Other turns use fresh context.
  Persisted contexts, tenant binding, independence between reviewers, and provider
  compatibility still require executor checks.

The registry must resolve immutable manifests, model revisions and presets before
execution. The version fields are references, not proof that an external model or
registry entry is immutable. Admission must bind the document to the authenticated
tenant/repository, content hash and actual run, enforce allowed capabilities,
check human permissions and verify publishing authorization. A `live` setting or
`requiredRole` in an untrusted document grants no permission. Required-work
failure, cancellation, budget exhaustion and timeouts must never produce approval.

## Compatibility and remaining acceptance

No migration or existing runtime is changed. Future interpreters and validation
endpoints can adopt this parser. Schema version changes require a new contract;
existing persisted versions must retain the interpreter contract they were pinned
to. The library does not mutate its input or persist a document.

Publication and validation of this replacement are independently testable. The
claim “covers every §14 node type” remains unverified while the original is absent.
The [campaign acceptance disposition](../governance/campaign-acceptance-interpretations.md#441--workflow-document-schema-and-examples)
adopts the bounded component criteria above and supersedes #441's unverifiable
original wording after independent review, protected integration and green main.
Source reconciliation remains open under #236 and may amend this replacement
without pretending the original was recovered.

## Validation endpoint

`POST /workflow-versions/validate` accepts a JSON document (up to 256 KiB) and
requires an `x-tenant-id` UUID and an authenticated, audited `workflow_validate` grant
for that tenant. The identity service grants it to verified organization owners and
administrators (`org_owner_admin`, `owner`, or `admin`) with a valid session,
Origin and CSRF token. The header selects a target; it does not establish identity or
permission. A missing authorization service or failed audit denies the request.
The response provides `graphValid` for the existing document and graph parser,
with actionable `invalid_document` errors containing paths and messages. A false
`graphValid` also covers invalid document shape. The endpoint does not accept
YAML; callers must parse it according to the restrictions above.

This is an incomplete diagnostic: `complete` and `valid` are always false. The
response lists unavailable tier mapping/model availability, independence and
permissions. Mandatory gates and per-node cost ceilings can be checked when the
server supplies a trusted tenant policy reader; otherwise both remain unavailable.
Budget policy remains unavailable because the reader does not provide tenant or
run budgets. Positive per-node budget bounds are checked by the schema, but tenant
budgets and execution semantics are not established by those bounds. The tier
mapping store currently reads pinned mapping records, but the document has no
mapping references and no trusted organization/repository/agent assignment and
policy resolver is wired here.
Connectivity is structural graph connectivity, not a live provider connection.
The result must not authorize persistence, activation, execution or publication;
those paths need their own trusted, current admission checks. No workflow can be
certified valid by this endpoint until those integrations and policies exist.

## Dashboard draft editor

The tenant dashboard offers a JSON draft editor, formatted preview and validation
button. It sends the parsed draft to the validation endpoint with the current
session and tenant, and shows returned paths and messages next to the editor.
Editing clears the previous result. Large or deeply nested drafts use a compact
preview to keep rendering bounded. The preview is not a saved workflow and the
incomplete diagnostic cannot approve activation. YAML editing remains open: the
web app has no hardened YAML decoder and the workflow contract above requires one.

The editor has no model picker or activation action, and warns before validation
that tenant model availability cannot be verified. A model identifier can still
be typed into a JSON draft; it is not an approved selection. Validation remains
incomplete for every draft, including ones with model turns. Per-model availability
and reasons require trusted tenant authorization and effective tier assignment
integration; the existing catalog seam and mapping metadata do not establish either.

Deployments must route `POST /workflow-versions/validate` to the identity-enabled
API on the dashboard's HTTPS origin, preserving the session cookie, Origin,
`x-tenant-id` and `x-ctr-csrf` headers and disabling caching. The API checks
current identity, tenant authorization and audit independently of the editor.

## Builder draft preparation

The unmounted `WorkflowBuilder` component is an offline preparation for the
visual builder. It shares the JSON editor and its diagnostic endpoint, and
allows nodes to be reordered by drag or move buttons without changing node
fields or dependencies. Node array order has no execution meaning. Malformed,
oversized or ambiguous drafts cannot be reordered; the editor retains them for
repair. Reordering clears the editor's previous validation result. Node and
connection editing still takes place in JSON, and the component is not exposed
on the dashboard.

Main already provides JSON graph validation and the incomplete policy diagnostic
above. It does not provide a complete validated builder output: the endpoint
cannot certify model availability or other tenant policy, and YAML editing is
unavailable. Engineering must complete visual node and connection editing,
tenant model checks, hardened YAML support and end-to-end validation before
claiming that criterion. The product owner must determine whether presets have
proven out and approve release sequencing; no such evidence or decision is
recorded here. Accessibility and usability must also be verified in a browser
before release.
