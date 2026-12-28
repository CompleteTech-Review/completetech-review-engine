# FrontendForge framework lint evidence

`projectFrameworkLintEvidence` is an offline Tier 0 projection of the existing
[ESLint JSON normalizer](json-normalizer.md). The caller supplies bytes, changed
files, ESLint provenance and an origin separately from the report, together with
an explicit nonempty set of exact framework rule IDs. No plugin prefixes or rule
suffixes are inferred. The configured set has at most 2,000 unique IDs, each at
most 512 UTF-16 units; invalid configuration is rejected. The full report is
validated before filtering, including unrelated and suppressed messages. The
normalizer's bounds, path rules, stable errors and changed-line classification
apply unchanged. Results retain report order and are immutable.

Active nonfatal diagnostics with configured IDs appear in `diagnostics`.
Messages with a null `ruleId` retain the display name `eslint` and match no
configured ID, including `eslint`. All fatal errors appear separately in
`parseErrors`, even if no rule matches.

An empty diagnostics list is not a successful lint run: inspect parse errors and
`reportedSuccess`, which remains null for ESLint. Suppressed diagnostics are
inert. An executed origin produces at most `static_tool`; caller-claimed and
model-inferred origins remain `model_inferred`. Only independently trusted code
may attest execution and version; report fields cannot grant authority. The
caller must authorize the repository and head, bind the report and changed lines
to them, establish tool and configuration provenance, and associate any result
with a finding before using it as evidence. The configured IDs are an assumption
chosen by that caller, not an approved framework inventory.

This module neither runs nor pins ESLint or plugins, verifies execution, ingests
CI, modifies a manifest, nor claims tests or runtime checks ran. It is not
exported from the shared package entry point. The existing normalizer already
provided the generic evidence mapping and changed-line handling; this projection
adds framework selection and exposes fatal errors. Sandbox execution or an
owner-approved model-only manifest, runtime integration, UI behavior, and live
verification remain for the relevant owners. The original specification is
unavailable, so full issue acceptance is not established by synthetic tests.
