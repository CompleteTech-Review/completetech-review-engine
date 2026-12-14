# Provider terms review template

<!-- ctr-key: CTR-E06-F05-T02 -->

Refs #326, #325 and #856; CTR-REQ-031 and CTR-REQ-047.

Copy the record section below into a new versioned review document. Start with
`UNREVIEWED — ACTIVATION DENIED`; retain that status while any required evidence,
authority or scope is unresolved. `PENDING` is a placeholder, never a runtime
decision. This template and the [pending inventory](provider-terms/README.md) do
not constitute legal advice, a provider review, an accepted launch decision or an
activation grant. Do not import them as approval records or seed data.

An authorized reviewer must establish the applicable terms from authoritative
provider/contract sources and record a decision for the exact intended use. A
repository contributor or engineering reviewer is not automatically authorized to
accept provider terms. Keep credentials, customer data, private account details
and contract contents out of public commits; use access-controlled evidence
references that authorized reviewers can inspect.

## Copyable review record

### Identity, authority and source evidence

| Field                                   | Value to complete                                                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Record ID and revision                  | PENDING — stable document identity and immutable revision                                                           |
| Status                                  | UNREVIEWED — ACTIVATION DENIED                                                                                      |
| Provider and contracting service/entity | PENDING — distinguish direct API, cloud intermediary and model licensor                                             |
| Repository provider identity            | PENDING — exact supported identifier, or explicitly unsupported                                                     |
| Launch decision reference               | PENDING — owner acceptance and exact selected route; a proposed ADR is insufficient                                 |
| Accountable review owner                | PENDING — authorized role and assignment evidence                                                                   |
| Reviewer identifier and role            | PENDING — approved identifier; avoid personal contact details in public records                                     |
| Reviewer authority                      | PENDING — delegation/decision-rights reference and scope of authority                                               |
| Canonical terms URL(s)                  | PENDING — official terms, service-specific terms, acceptable-use policy, DPA and applicable model license           |
| Applicable signed agreement/override    | PENDING — controlled reference, parties/service scope and precedence over public terms, if any                      |
| Terms version/effective date            | PENDING — each document's version/date; explicitly state if undated                                                 |
| Date/time sources checked               | PENDING — actual retrieval/review instant, not the drafting or inventory date                                       |
| Retained source evidence                | PENDING — immutable snapshot/reference and digest for each source, with access location                             |
| Evidence document URL                   | PENDING — stable HTTPS review-evidence reference suitable for `documentUrl`; no credentials or signed access tokens |
| Supersedes / related records            | PENDING — prior decision/revocation IDs; preserve history                                                           |

### Intended sourcing and use

| Field                        | Value to complete                                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Sourcing                     | PENDING — `managed`, `byok`, `self_hosted` or `subscription`; use separate records for materially different routes |
| Intended workload            | PENDING — code review, verification, prompt/response processing and any other proposed use                         |
| Data categories and controls | PENDING — permitted inputs/outputs, sensitive-data exclusions, redaction and customer commitments                  |
| Models and features          | PENDING — exact models/profile, streaming, structured output, caching and other requested features                 |
| Credential provenance        | PENDING — commercial API/cloud/BYOK/subscription provenance evidence reference; never a secret value               |
| Tenant/configuration scope   | PENDING — controlled references to exact tenants, accounts, connection/connector revisions and deployment scope    |
| Geographic scope             | PENDING — requested processing/storage Regions, transfers and failover destinations                                |

### Restrictions and required controls

For each row, cite the applicable source section and retained evidence. Use
`UNKNOWN — ACTIVATION DENIED` when unresolved. An `N/A` requires an explanation
and reviewer evidence; absence of a restriction is not evidence of permission.

| Topic                            | Finding, source section, required control and verification evidence                                                                       |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Intended use and automation      | PENDING — service integration, commercial use, code review and prohibited uses                                                            |
| Subscription sourcing            | PENDING — explicit permission for the intended runtime; API-key permission does not imply subscription permission                         |
| Training/model improvement       | PENDING — defaults, opt-out terms, covered data, exceptions and proof of configured controls                                              |
| Retention and deletion           | PENDING — prompts, outputs, logs, abuse monitoring, caches, backups, deletion timing and exceptions                                       |
| Zero retention                   | PENDING — eligibility, contractual scope, feature exclusions and actual account/route configuration evidence; do not infer from marketing |
| Region and residency             | PENDING — processing/storage/transfer limits, subprocessors, failover and proof the route enforces them                                   |
| Licensing and downstream rights  | PENDING — model/weights license, input/output rights, redistribution, attribution and cloud/model license interaction                     |
| Security and privacy obligations | PENDING — DPA, access/logging controls, incident duties and customer commitments                                                          |
| Other conditions                 | PENDING — rate/account constraints, change notification, contractual exceptions and unresolved questions                                  |

### Scoped outcome and validity

| Field                              | Value to complete                                                                                                                |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Outcome                            | PENDING — authorized reviewer records `approved` or `rejected` for the exact scope; pending/unknown never maps to approval       |
| Rationale and evidence             | PENDING — reasoned permission/restriction finding with source references; document unresolved blockers                           |
| Approved scope and exclusions      | PENDING — exact service, sourcing, models/features, data, Regions, tenant/configuration revisions and conditions                 |
| Required controls satisfied        | PENDING — evidence per condition and accountable verifier; unmet conditions keep activation denied                               |
| Reviewed at                        | PENDING — actual decision timestamp with time zone                                                                               |
| Expires at                         | PENDING — explicit timestamp after review; managed registry validity must not exceed 90 days                                     |
| Re-review triggers                 | PENDING — terms/license/account/Region/model/feature/configuration or customer requirement changes; expiry and incident findings |
| Revocation authority and procedure | PENDING — accountable role, controlled process and evidence reference; preserve original approval                                |
| Revocation status                  | PENDING — when applicable, actual `revokedAt` or authoritative subscription revocation record and reason/reference               |
| Approval provenance                | PENDING — reviewer decision reference, owner/delegation evidence, reviewed document revision/digest and actual approval instant  |
| Provisioning evidence              | PENDING — authorized process reference, exact resulting record ID and read-back evidence; never a fabricated receipt             |

### Binding to the existing engineering guards

These are two distinct contracts. Complete the applicable binding from trusted
configuration and actual review evidence; do not turn placeholders into a runtime
row or relabel a managed API as subscription sourcing. A Markdown decision alone
does not provision either store.

#### Subscription preflight binding

Complete one value per field for a subscription route. The eight identifier
fields from `id` through `reviewedBy` below each require a string of 1–256
Unicode code points with no leading or trailing whitespace. Copy each identifier
exactly from its authoritative source. Resolve discrepancies with the record
owner before provisioning.

| Field               | Source                                              | Value to complete |
| ------------------- | --------------------------------------------------- | ----------------- |
| `id`                | Immutable review record ID                          | PENDING           |
| `revision`          | Review record revision                              | PENDING           |
| `tenantId`          | Authenticated tenant for the reviewed configuration | PENDING           |
| `connectorId`       | Reviewed connector identity within that tenant      | PENDING           |
| `connectorRevision` | Revision of the reviewed connector configuration    | PENDING           |
| `provider`          | Exact provider identifier on that configuration     | PENDING           |
| `termsVersion`      | Exact terms version on that configuration           | PENDING           |
| `reviewedBy`        | Authorized reviewer identifier                      | PENDING           |
| `decision`          | Recorded decision for this scope                    | PENDING           |
| `reviewedAt`        | Actual decision timestamp                           | PENDING           |
| `expiresAt`         | End of the review validity interval                 | PENDING           |

The [subscription guard](../architecture/connector-terms-guard.md) accepts only
`approved`, `rejected` or `revoked` decisions; an approval is valid in
`[reviewedAt, expiresAt)`. Its timestamps allow whole seconds or one to three
fractional digits with a time zone. The enable writer must atomically recheck
configuration/review revisions and expiry; the existing source preflight does not
implement a persistent subscription enable path. Subsequent live calls must
enforce current eligibility.

#### Managed provider activation binding

Record `id`, `tenantId`, exact `connectionId` and positive `connectionVersion`,
database-derived `providerFingerprint`, trusted `contractVersion` and
`contractSha256`, HTTPS `documentUrl`, `reviewedBy`, `reviewedAt`, `expiresAt`,
`decision` and `revokedAt`.

Record the activation-contract artifact, immutable version and `sha256:` digest
separately from vendor-source digests. The digest must match the contract pinned
in trusted deployment configuration. A terms URL, model name, API key or mutable
configuration flag is not that binding. Scope changes require a fresh review and
the matching new configuration/version rather than reusing a prior approval.

The [managed registry](../architecture/model-registry.md) accepts `approved` or
`rejected`, with separate `revokedAt`. Its owner-controlled evidence process must
provision the immutable review; ordinary registry operators/services cannot
create approvals. New records supersede decisions while preserving history;
revocation cannot be cleared or rewritten. Admission requires the current matching
review before secret resolution and rechecks before network requests. Missing,
rejected, revoked, expired, future-dated, mismatched or unavailable evidence denies
activation. Runtime storage of a reference does not verify its legal content.

### Completion evidence checklist

- [ ] Owner accepted the launch route and assigned an authorized terms reviewer.
- [ ] Applicable canonical sources and actual checked date/version are retained.
- [ ] Intended use, training, retention/zero-retention, region and licensing findings have evidence.
- [ ] Reviewer recorded a scoped outcome, authority, conditions and provenance.
- [ ] Exact configuration/contract binding, expiry and revocation process are recorded.
- [ ] Required controls and authorized provisioning have real read-back evidence.
- [ ] Inventory links to the completed immutable record; missing providers stay pending.

Completing this checklist requires real review evidence. Offline protocol tests,
synthetic guard fixtures, a proposed ADR and this template do not satisfy the
actual provider-record criterion of #326. See
[ADR-0002](../adr/0002-managed-inference-providers.md) and
[ADR-0012](../adr/0012-provider-source-activation-boundary.md).
