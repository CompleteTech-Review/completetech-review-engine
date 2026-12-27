# Repository configuration contract v1

Tracking: #618, `CTR-E17-F02-T01`, CTR-REQ-023.

This contract describes `.github/multi-agent-review.yml` in a repository. It is a
new replacement engineering contract derived from the issue and existing
policy resolver. The original §11/§15 text is unavailable (#236); these fields and
limits are not claimed to reproduce it. The published JSON Schema validates the
JSON-compatible value obtained after YAML decoding. A YAML decoder must reject
duplicate mapping keys, unsupported tags, aliases with excessive expansion, and
non-JSON values before schema validation. This module does not parse YAML or fetch
GitHub files. Trusted base-branch retrieval remains #619; parsing a value does not
establish its origin.

## Fields

Only `schemaVersion: 1` is required. Unknown fields at every object level are
rejected. Omitted settings inherit policy; they do not reset defaults.

| Field                | Meaning and engineering limit                                                                                                                                                                                                                                                                                                                                               |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agents`             | Up to 30 nonempty registry keys; selected agents become mandatory in policy composition. Keys use lowercase letters/digits separated by hyphens, up to 63 characters. The registry must separately verify that keys exist.                                                                                                                                                  |
| `paths`              | Explicit `include` (1–128) and `exclude` (0–128) lists. Selectors are repository-relative restricted globs, up to 256 characters each. Letters, digits, `_`, `.`, `-`, `/`, `*`, `?` only; absolute paths, empty path segments (including trailing slashes) and `.`/`..` segments are rejected. `**` must be a whole path segment. No shell or regex execution is provided. |
| `thresholds`         | Existing policy fields: evidence floor, severity, confidence, comment cap, verifier/isolation requirements, positive review-unit cap and provider allowlist (at most 64 registry keys). Values must subsequently tighten inherited policy.                                                                                                                                  |
| `preset`             | Registry key plus pinned numeric three-part version; registry lookup and workflow execution are separate.                                                                                                                                                                                                                                                                   |
| `customInstructions` | At most 16,384 Unicode code points of untrusted text. It grants no permission and cannot override policy, choose tools or run commands.                                                                                                                                                                                                                                     |

`resolveRepositoryPolicy` validates the configuration and composes its thresholds
and mandatory agents through the existing `resolvePolicy` engine. Supply the
trusted source revision as `sourceVersion` for policy provenance. The engine
rejects relaxed confidence/evidence/severity thresholds, expanded provider or
budget limits, disabled inherited security flags, and removed mandatory agents.
The schema cannot compare against organization policy by itself. A plain successful
schema parse is never authorization. Path exclusions and presets cannot suppress
organization-mandatory review work; a future selection consumer must preserve that
invariant. No selection or inference execution is implemented in this slice.

The schema itself forbids `model_inferred` as a blocking evidence floor. Optional
text remains untrusted even when it is valid configuration. No instruction is
executed, interpolated into shell commands, fetched as a URL or treated as a grant.

## Published artifacts

User configuration examples live under `schemas/examples/`, separately from
`policies/examples/`, which OPA loads as executable policy and shared data.

- [JSON Schema](../../schemas/repository-policy-v1.schema.json)
- [JSON example](../../schemas/examples/repository-policy-v1.json)
- [YAML example](../../schemas/examples/repository-policy-v1.yml)

Example selectors concern optional work only. An empty provider allowlist denies
all providers; omission inherits the existing allowlist. Repeated selectors or
agent keys are harmless redundant data, not deduplicated by this parser.

Validation: targeted `repository-policy.test.ts`, generated-schema drift check,
and inherited-policy rejection tests. Revert the schema/export/artifacts together
to roll back. No runtime route or repository-fetch behavior changes here.

## Dashboard preview

The dashboard preview includes an explicitly fictional policy table with values,
file or server sources, and inherited constraints for agents, models, presets,
risk, budgets and thresholds. It is a presentation example, not an authorized
repository policy view or evidence of a live configuration. The resolver already
tracks the scope of policy fields, but scope alone does not establish whether a
setting came from a file or server, and the current repository schema does not
cover models or risk. A production view needs an authorized repository-scoped
read API and trusted effective values, source information and inherited constraints
for all displayed settings. No live policy editing or repository change preview is provided. The page illustrates a fictional change and a blocked mandatory-agent removal.

## Offline change preview

`previewRepositoryPolicyChange` compares current and proposed repository policy
against supplied platform and organization layers. It reports sorted, deduplicated
added and removed effective mandatory agents, or blocks a proposed relaxation with
its policy field. Both configurations are validated through the existing resolver;
invalid current data and invalid inputs fail rather than granting permission.
Omitted fields inherit, so removing a repository-only agent is permitted while
organization-mandatory agents remain required. This compares policy agents only,
not routing decisions, presets or path selections.

The preview is a pure calculation, not an authorization or write operation. An
integrator must obtain complete trusted current policy and inherited layers, check
repository admin authority, and revalidate atomically against current policy when
applying a change. The authorized repository-scoped read and policy editor remain
unavailable, so the dashboard does not yet show live change previews or enforce
writes. A registry must validate agent identities and a selection consumer must
preserve the mandatory routing floor.

## Edit preparation

`prepareRepositoryPolicyEdit` is an offline preparation step for a proposed full
configuration. It requires the user to choose `pull-request` or `server-override`
and rejects a choice absent from the caller-supplied allowed modes. It validates
against the existing schema and inherited tighten-only policy. It neither decides
which modes are permitted nor authorizes the caller. The allowed modes, inherited
layers and source version must come from trusted, repository-scoped server state;
client-supplied values are not authority. The source version passed to this helper
is provenance supplied by the caller, not proof of a current base branch.

No dashboard edit, PR creation, override storage or edit audit is wired here.
A production implementation needs the authorized policy view, a policy defining
available edit modes, scoped write authorization, durable audit and write adapters,
plus concurrency and failure handling that avoids unaudited changes. It must bind
PR changes to the trusted base configuration and preserve CTR-REQ-023: a review
never uses its own PR-head configuration. Override conflict semantics are tracked
separately under `CTR-E17-F08-T02`. This preparation is not an applied or audited edit.

## File and server override conflicts

`resolveRepositoryPolicyOverride` composes a validated base file and inherited
policy with a server override offline. The caller supplies trusted base and override
revisions. Only thresholds and additional mandatory agents are accepted; paths,
presets and custom instructions have no defined tightening order and are rejected.
Agent entries add to the base mandatory set. Each threshold is checked against the
resolved base policy using the existing tightening rules. A relaxation is ignored
and reported with the field, effective base value, attempted server value and
retained effective value; other valid tightening fields still apply. Equal values
are accepted. The returned base value can come from inherited policy rather than
an explicit file setting. Resolve again against the current trusted base revision
whenever either input changes. Invalid input fails the entire calculation.

This is an offline calculation and conflict data, not a dashboard display or an
applied override. The edit preparation helper does not bind an override to the
current base file. The owner of the blocked dashboard edit flow must integrate
this calculation at both write and effective-policy read boundaries, display its
conflicts, provide scoped authorization and atomic audited storage, and handle
concurrent base or override changes. Until then it does not enforce production
server overrides or show live conflicts. The original §11/§15 remains unavailable;
this uses the existing replacement tightening contract and makes no owner decision.
