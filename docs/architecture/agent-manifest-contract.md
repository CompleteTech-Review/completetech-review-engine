# Agent manifest replacement contract v1

Refs #419 (`CTR-E12-F01-T01`), #236; CTR-REQ-002, CTR-REQ-024 and CTR-REQ-043.

This is a new engineering contract derived from the recorded issue outcome and
requirements, **not a recovered copy of Product Spec v1.2 §6A**. The original
section is unavailable. Its complete field coverage has not been verified, so
#419's original §6A acceptance criterion stays open. This source slice publishes a
machine-readable contract and illustrative examples; it does not deliver the
registry, executable rubrics, runtime, thirty specialists or evaluation floors.

## Entry points and compatibility

- `AgentManifestV1Schema` from `@ctr/core` validates this strict contract.
- `schemas/agent-manifest.v1.schema.json` publishes the same validator as JSON
  Schema draft 2020-12. Tests reject drift between it and the runtime definition.
- `schemas/examples/agent-dedicated.v1.json` illustrates a dedicated security
  agent; `agent-fusible.v1.json` illustrates a fusible agent with an interview
  rubric. The referenced rubrics, presets, tools and workflows are **illustrative
  identifiers**, not installed definitions or evidence of execution.
- `AgentManifestSchema` and `AgentManifest` retain their legacy shape for the
  current fixture pipeline. They are not aliases for v1. A registry adopting v1
  must deliberately select the new parser and resolve its references before use.
  Passing v1 through the legacy parser is not a supported migration.

No database migration is needed for the JSON document column. The v1 key and
version shapes fit the existing `agent_manifests` constraints. Persistence,
reference resolution, immutability and runtime enforcement remain separate work.

## Field semantics

| Field                                            | Meaning                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`                                  | Literal `1`; versions of this contract are distinct from agent versions.                                                                                                                                                                                                                                                         |
| `key`, `name`, `version`, `scope`, `disciplines` | Stable key, display name, three-part numeric agent version, declared scope and discipline identifiers. Keys are 2–64 lowercase alphanumeric/hyphen characters, starting alphanumeric.                                                                                                                                            |
| `applicability.paths`                            | Nonempty list of repository-relative glob declarations. Matching semantics are delegated to the routing implementation; this schema checks strings only.                                                                                                                                                                         |
| `applicability.languages`, `changeSignals`       | Additional declarative filters. Empty lists mean no restriction on that dimension; populated dimensions combine with paths using AND, alternatives within a dimension use OR.                                                                                                                                                    |
| `evidenceByTier`                                 | All three keys `0`, `1`, `2` are required. Values identify evidence tools for the platform baseline, customer CI, and preview/specialist-tool tiers respectively, matching the existing `EvidenceTierSchema`. Empty means no declared tool at that tier. A declaration grants no evidence level or permission to execute a tool. |
| `rubricRef`                                      | Required version-pinned review rubric reference `{key, version}`.                                                                                                                                                                                                                                                                |
| `interviewRubricRef`                             | Version-pinned interview rubric or explicit `null` when the agent has no interview capability.                                                                                                                                                                                                                                   |
| `severityMap`                                    | Rule identifiers mapped to the existing severity vocabulary. Severity cannot promote model-inferred evidence into a blocking result.                                                                                                                                                                                             |
| `budgetWeight`                                   | Positive relative allocation weight, retained from the legacy vocabulary.                                                                                                                                                                                                                                                        |
| `budget`                                         | Positive integral maximum turns, input tokens, output tokens and elapsed milliseconds. Runtime must enforce the effective tighter policy limits before starting work and while running.                                                                                                                                          |
| `fusion`                                         | Explicit eligibility plus mandatory `attribution: "per-agent"`. Eligibility is not permission to discard separate finding/usage attribution. `false` requires a dedicated execution.                                                                                                                                             |
| `defaultPreset`, `workflowRef`                   | Version-pinned references. A registry must resolve them and reject missing/incompatible definitions; schema validation alone cannot do that.                                                                                                                                                                                     |
| `outputs`                                        | Nonempty list of output-contract identifiers for registry resolution.                                                                                                                                                                                                                                                            |

Language identifiers are distinct from manifest and reference keys. They contain
1–64 lowercase ASCII characters, start with a letter, and then allow letters,
digits, `.`, `+`, `#` and `-`. Examples include `c`, `r`, `c++`, `c#`, `f#`,
`objective-c` and `typescript`. These are identifiers, not display names; spaces,
uppercase characters and path separators are rejected. A consuming router must
resolve the declared identifiers; this contract provides no alias mapping.
Manifest and reference keys retain their separate two-character minimum.

Unknown properties are rejected at every object boundary. Contract-level ceilings
(100 turns, ten million tokens per direction, one hour; 100 list entries and severity
rules, 64 characters per version, and 2,000
characters per descriptive string) bound these fields and catch mistakes. These
are engineering validation ceilings, not purchased quotas, recommended spending
levels or authorization. More restrictive organization/runtime limits take
precedence. The schema cannot prove the honesty of a declaration, file existence,
provider capability, tool isolation or live execution.

Severity-map rule names may contain namespaces such as `security/no-eval`.
The reserved `__proto__` property is rejected before record parsing so it cannot
silently disappear. The published JSON Schema rejects the same reserved key.

## Contribution and regeneration

Change the Zod definition in `packages/core/src/agent.ts`, regenerate the published
schema, update examples and tests, and review compatibility. A breaking contract
change requires a new schema version; do not reinterpret an existing version.

```sh
pnpm --filter @ctr/core build
node --input-type=module -e 'import { writeFileSync } from "node:fs"; import { AGENT_MANIFEST_V1_JSON_SCHEMA } from "./packages/core/dist/agent.js"; writeFileSync("schemas/agent-manifest.v1.schema.json", JSON.stringify(AGENT_MANIFEST_V1_JSON_SCHEMA, null, 2) + "\n");'
pnpm exec prettier --write schemas/agent-manifest.v1.schema.json
pnpm --filter @ctr/core test
pnpm verify
```

The examples are tested against the runtime schema, including preservation of all
fields. Negative tests cover unknown properties, missing references, wrong schema
versions, unsupported tiers, invalid numeric limits and lost attribution. They do
not establish the registry/runtime acceptance criteria of later issues.

## Illustrative inventory conformance

Core tests discover direct children of `schemas/examples` whose names begin with
`agent` (case-insensitively). Each must be a regular file named
`agent-<lowercase-hyphenated-name>.v1.json`; unexpected agent-like names and an
empty inventory fail. Every discovered unmodified JSON value must satisfy the
published draft-2020-12 schema and the runtime V1 parser without losing fields.
The core test cache includes the published schema and examples directory. These
are illustrative examples, not an authoritative production inventory or evidence
of thirty executable specialists. Validation does not resolve references or
establish runtime attribution; original section 6A remains unavailable.

The harness uses ordinary `JSON.parse` semantics: duplicate object keys are not
detected and later values replace earlier ones. Filename labels are bounded and
sanitized for entry naming, file-read/JSON, and conformance failures; directory
listing and initial schema loading errors may retain underlying filesystem details.
