# Anthropic API — pending terms evidence

<!-- ctr-key: CTR-E06-F05-T02 -->

**UNREVIEWED — ACTIVATION DENIED.** This is an offline evidence request, not a
terms-review outcome, runtime record, legal approval or launch decision.

| Item                                                     | Repository fact or unresolved evidence                                                                                                                                                                                                                  |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Candidate route                                          | Direct commercial Anthropic API, `managed`; recommended in [Proposed ADR-0002](../../adr/0002-managed-inference-providers.md)                                                                                                                           |
| Source declaration                                       | [Anthropic profile](../../architecture/anthropic-provider.md): fixed first-party Messages transport, commercial API key, no subscription fallback; [ADR-0012](../../adr/0012-provider-source-activation-boundary.md) permits source/protocol tests only |
| Registry identity                                        | `anthropic`, fixed origin `https://api.anthropic.com`; exact tenant, connection/version, model/profile and account scope PENDING                                                                                                                        |
| Canonical terms URL(s), version and checked date         | PENDING — no legal source has been retrieved or checked for this request                                                                                                                                                                                |
| Authorized reviewer and authority                        | PENDING — program owner must assign and document delegation                                                                                                                                                                                             |
| Training and retention/zero-retention                    | UNKNOWN — ACTIVATION DENIED; applicable terms and actual account/feature controls need evidence                                                                                                                                                         |
| Region, licensing and intended-use restrictions          | UNKNOWN — ACTIVATION DENIED; complete each template topic for the selected scope                                                                                                                                                                        |
| Outcome, reviewed at, expires at and approval provenance | PENDING — no review decision or approval timestamp exists in this request                                                                                                                                                                               |
| Binding/provisioning                                     | PENDING — exact tenant/connection version, derived fingerprint, trusted activation contract version/digest, controlled HTTPS evidence URL and owner-process read-back                                                                                   |
| Revocation/re-review                                     | PENDING — accountable process and triggers; no approval exists here to revoke                                                                                                                                                                           |

The implemented adapter and its owned protocol tests establish source behavior
only. They do not establish terms, retention, live provider conformance or an
accepted launch route. Commercial API permission must not be extended to consumer
subscription use; repository policy excludes Anthropic consumer subscription
runtimes.

Unblock by following the [inventory steps](README.md#exact-owner-and-evidence-unblock-steps)
and completing a new [review record](../provider-terms-review-template.md) with
actual source evidence and authorized outcome. Keep this request pending until a
completed record is linked and its exact scope reconciled against the owner
decision. No live call is authorized by this document.
