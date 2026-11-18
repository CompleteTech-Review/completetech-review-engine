# Open weights through Amazon Bedrock — pending terms evidence

<!-- ctr-key: CTR-E06-F05-T02 -->

**UNREVIEWED — ACTIVATION DENIED.** This is an offline evidence request, not a
terms-review outcome, runtime record, legal approval or launch decision.

| Item                                                     | Repository fact or unresolved evidence                                                                                                                                                                                        |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Candidate route                                          | Open weights through Amazon Bedrock; recommended in [Proposed ADR-0002](../../adr/0002-managed-inference-providers.md)                                                                                                        |
| Sourcing boundary                                        | Proposed managed cloud route, not an implied self-hosted deployment or consumer subscription; exact model/licensor/Region and owner selection PENDING                                                                         |
| Registry/transport boundary                              | Current [registry identities](../../architecture/model-registry.md) are `mock`, `openai`, `anthropic`; no Bedrock identity/transport is supplied by this request. Do not alias it to an existing provider to bypass admission |
| Canonical terms URL(s), version and checked date         | PENDING — cloud terms, service-specific terms, applicable agreements and exact model/weights licenses need separate retained evidence; none checked here                                                                      |
| Authorized reviewer and authority                        | PENDING — program owner must assign and document delegation                                                                                                                                                                   |
| Training and retention/zero-retention                    | UNKNOWN — ACTIVATION DENIED; applicable cloud/model route and configured account/feature controls need evidence                                                                                                               |
| Region and residency                                     | UNKNOWN — ACTIVATION DENIED; exact Region availability, processing/storage, transfers and failover scope need evidence                                                                                                        |
| Licensing and intended-use restrictions                  | UNKNOWN — ACTIVATION DENIED; model/weights license and cloud terms must both permit the selected use                                                                                                                          |
| Outcome, reviewed at, expires at and approval provenance | PENDING — no review decision or approval timestamp exists in this request                                                                                                                                                     |
| Binding/provisioning                                     | PENDING — supported reviewed provider identity/transport and exact tenant/configuration/activation-contract binding, evidence URL and owner-process read-back                                                                 |
| Revocation/re-review                                     | PENDING — accountable process and triggers; no approval exists here to revoke                                                                                                                                                 |

“Open weights” does not establish license permission, a chosen model or cloud
availability. The direct Anthropic API source profile does not implement a
Bedrock route; permission for one route does not approve another.

Unblock by following the [inventory steps](README.md#exact-owner-and-evidence-unblock-steps)
and completing a new [review record](../provider-terms-review-template.md) with
actual source evidence and authorized outcome. Keep this request pending until a
completed record is linked and its exact scope reconciled against the owner
decision. A supported cloud transport and its engineering evidence remain
separate work; no live call is authorized by this document.
