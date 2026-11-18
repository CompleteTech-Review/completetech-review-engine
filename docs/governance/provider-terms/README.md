# Provider terms evidence inventory

<!-- ctr-key: CTR-E06-F05-T02 -->

Inventory prepared for the 2026-11-17 engineering campaign. **No provider terms
were checked or approved by this inventory. Every entry below is UNREVIEWED —
ACTIVATION DENIED.** Pending documents are evidence requests, not completed
terms-review records, launch selections, rejected legal findings or runtime seed
data. Do not provision them into either guard's authoritative evidence store.

## Repository-derived scope

[ADR-0002](../../adr/0002-managed-inference-providers.md) proposes Anthropic API,
OpenAI API and open weights through Amazon Bedrock. It remains **Proposed**; the
owner has not accepted a launch set in that source. These are therefore candidate
review work items. A final launch-provider list must come from an actual owner
decision, including any additions or route changes.

| Declared candidate route            | Pending evidence request                                           | Repository evidence and current boundary                                                                                                                                                                              |
| ----------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Anthropic direct commercial API     | [anthropic-api.pending.md](anthropic-api.pending.md)               | ADR-0002 recommendation; [Anthropic source profile](../../architecture/anthropic-provider.md) and [registry composition](../../architecture/model-registry.md) provide disabled/admitted source, not terms acceptance |
| OpenAI direct commercial API        | [openai-api.pending.md](openai-api.pending.md)                     | ADR-0002 recommendation; registry metadata permits `openai`, but an identity is not an approved adapter or review                                                                                                     |
| Open weights through Amazon Bedrock | [bedrock-open-weights.pending.md](bedrock-open-weights.pending.md) | ADR-0002 recommendation; exact model/license/Region route unresolved; this is not a current supported registry provider identity                                                                                      |

The [registry declaration](../../architecture/model-registry.md) also includes
credentialless `mock` at `mock://local`; it is offline evidence and not a launch
provider or substitute legal record. Google Vertex AI appears as an option in
ADR-0002, not in its recommended decision. Neither is silently promoted into the
launch set here. Any later owner-selected route needs its own scoped review.

## Issue #326 acceptance remains open

The original outcome is “Terms-review record template and the first records for
launch providers.” Its criteria are unchanged:

| Original criterion                                                | Evidence available here                                                                                         | Remaining gap                                                          |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Template captures provider, terms URL, date, reviewer and outcome | [Copyable template](../provider-terms-review-template.md), including authority, restrictions and guard bindings | Authorized reviewers must fill it with actual evidence                 |
| Records exist for each launch provider                            | Pending requests cover the three recommended routes only                                                        | **Unmet:** accepted launch set and actual completed reviews are absent |

This work must not close #326 or treat placeholder existence as completion. The
blocking #325 subscription-guard integration remains separate; its source
preflight is not a production connector-enable transaction. #856's actual
training, retention/zero-retention and region evidence is also still required.
ADR-0012 allows engineering source/protocol work, not provider acceptance.

## Exact owner and evidence unblock steps

1. **Program owner (CompleteTech LLC per ADR-0002):** record acceptance or revision
   of the proposed launch set in the authoritative decision process. Identify
   each provider, intermediary, sourcing mode, model/license and required Region.
   Assign an accountable terms-review owner and record reviewer delegation; no
   individual reviewer assignment is supplied by this inventory.
2. **Authorized terms reviewer:** copy the template for each selected route, obtain
   applicable canonical terms/agreements and model licenses, retain checked
   versions and source evidence, and assess the exact intended use. Resolve the
   training, retention/zero-retention, region and licensing questions with cited
   evidence. Record actual checked/review timestamps; the inventory date is not
   either timestamp.
3. **Review owner and control owners:** record the scoped approval or rejection,
   authority/provenance, conditions, expiry, re-review triggers and revocation
   process. Verify any required account/route controls with real evidence before
   representing conditions as satisfied. A missing or unresolved condition keeps
   activation denied.
4. **Owner-controlled deployment/evidence authority:** bind eligible actual reviews
   to exact tenant/connection revisions and the configured activation-contract
   version/digest; provision through the separate controlled process described in
   the registry contract and retain read-back evidence. Do not add an approval
   command, seed synthetic rows or use ordinary service/operator credentials for
   this purpose. For subscription routes, supply the separate authoritative
   connector review/configuration revisions and complete #325's enable/invocation
   integration before activation.
5. **Issue owner:** reconcile the accepted launch list against links to actual
   completed records, with no missing selected provider. Keep #326 open until its
   original criteria and the repository Definition of Done are met. Legal review,
   activation provisioning, capability conformance and deployment acceptance are
   distinct evidence; one does not establish the others.

## Evidence provenance and limits

This inventory is an offline reading of repository declarations imported from
protected main `36ee69c1128460c6e1fd86756e9045beb61e5615` (tree
`8c4c80ac24f2211881d20d0a36040c57ad8c8b91`). No provider website, account,
contract, production store or external reviewer was consulted. Canonical legal
URLs are intentionally unresolved, rather than guessed from protocol references.
There are no approved records, actual reviewer identities, checked terms dates,
credential values or invented approval receipts in this directory.
