# Architecture Decision Records

<!-- ctr-key: CTR-E01-F05-T01 -->

An ADR records a decision that changes how the product behaves, costs money, or
constrains future work. ADRs are how the owner's decisions become binding without
being re-litigated in every issue.

## When an ADR is required

Write an ADR when a change:

- selects a vendor, hosting platform or billing channel;
- changes a public API, data-retention rule or security boundary;
- enables a capability that was deliberately excluded from v1;
- resolves ambiguity where two reasonable interpretations produce different
  customer-visible behaviour.

An ADR is not needed for reversible implementation details inside an agreed design.

## Numbering

- Files are `NNNN-short-slug.md`, numbered from `0001` in creation order.
- Numbers are never reused, even when an ADR is rejected or superseded.
- The template itself is `0000-template.md` and is never a decision.

## Status lifecycle

| Status       | Meaning                                                              |
| ------------ | -------------------------------------------------------------------- |
| `Proposed`   | Written with a recommendation; does not bind until the owner accepts |
| `Accepted`   | Owner accepted it; the decision is binding                           |
| `Rejected`   | Owner declined it; the reasoning stays on record                     |
| `Superseded` | Replaced by a later ADR; the later ADR is linked                     |
| `Deprecated` | Still true but no longer relevant; kept for history                  |

Only the owner moves an ADR to `Accepted`. An agent may write a `Proposed` ADR with a
recommended default; it must not mark it accepted or implement a decision the issue
marks `needs:adr`/`needs:decision` as though it were settled.

## Process

1. Copy `0000-template.md` to the next number.
2. Fill in context, options, recommendation and consequences. Cite evidence.
3. Open a pull request. Link the ADR from the issue that depends on it.
4. The owner accepts, rejects or requests changes. Acceptance is recorded in the
   ADR and in the issue.
5. If an accepted ADR is replaced, update its status to `Superseded` and link the
   replacement. Do not edit the old decision's reasoning.
6. If an accepted decision changes the manifest, publish a new manifest version and
   record the ADR in the change note.

## Index

| ADR                                                            | Decision                                       | Status     |
| -------------------------------------------------------------- | ---------------------------------------------- | ---------- |
| [0001](0001-launch-market.md)                                  | Launch market                                  | Proposed   |
| [0002](0002-managed-inference-providers.md)                    | Launch providers for managed inference         | Proposed   |
| [0003](0003-approve-capability.md)                             | APPROVE capability in v1                       | Proposed   |
| [0004](0004-product-name.md)                                   | Product and organization name                  | Proposed   |
| [0005](0005-tech-writer-delivery.md)                           | Tech Writer delivery                           | Proposed   |
| [0006](0006-tech-writer-pricing.md)                            | Tech Writer pricing                            | Proposed   |
| [0007](0007-row-level-security.md)                             | Row Level Security for tenant isolation        | Superseded |
| [0008](0008-hosting-platform-and-iac.md)                       | Hosting platform and infrastructure-as-code    | Accepted   |
| [0009](0009-temporal-deployment.md)                            | Temporal deployment: Temporal Cloud            | Accepted   |
| [0010](0010-enforced-tenant-database-sessions.md)              | Enforced tenant database sessions              | Accepted   |
| [0011](0011-ambiguous-publication-credential-continuations.md) | Ambiguous publication credential continuations | Accepted   |
| [0012](0012-provider-source-activation-boundary.md)            | Provider source and activation boundary        | Accepted   |
