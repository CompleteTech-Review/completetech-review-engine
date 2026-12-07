# 0002 — Launch providers for platform-managed inference

- **Status:** Accepted (delegated engineering decision)
- **Date:** 2026-11-02 (accepted 2026-12-07 under explicit owner delegation)
- **Owner:** CompleteTech LLC
- **Supersedes:** none
- **Superseded by:** none
- **Tracking issue:** #248

## Context

CompleteTech Review needs at least two vendors so independent review and verifier
turns can cross vendor boundaries, plus an open-weights path so a customer is not
locked to one commercial API. Provider terms must permit the intended use,
including zero-retention options where required.

The manifest default is two vendors plus one open-weights path (§10, CTR-REQ-054).

## Decision drivers

- Cross-vendor verification is a product requirement, not a preference.
- Enterprise buyers need a data-retention story per provider.
- The open-weights path provides a cost and residency alternative.
- Every provider must pass capability conformance before routing to it.

## Options considered

| Option                                                      | Benefits                                                                       | Costs and risks                                                                 |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| Anthropic API + OpenAI API + open weights on Amazon Bedrock | Two independent commercial vendors; managed open-weights path; mature tool use | Two contracts and two retention reviews; Bedrock availability differs by Region |
| Anthropic API + Google Vertex AI + open weights             | Strong cloud integration                                                       | Vertex adds a third cloud control plane in v1                                   |
| Open weights only                                           | Lowest marginal cost                                                           | Weakest structured-output reliability; no cross-vendor verification             |

## Decision

Use:

1. **Anthropic API** as the first managed vendor;
2. **OpenAI API** as the second managed vendor and the vendor that E06 implements
   for cross-vendor verification;
3. **open weights through Amazon Bedrock** as the open-weights path.

No subscription-backed connector is enabled unless its provider terms permit it.
Anthropic models are served through API keys or supported cloud providers, never
through a consumer subscription runtime (§10, CTR-REQ-031).

Accepted on 2026-12-07 as a delegated engineering decision under the owner's
explicit delegation to settle the launch provider architecture for E06 adapter
and gateway engineering work (`CTR-E06-F03-T01` Anthropic API, `CTR-E06-F07-T01`
OpenAI API as the named second vendor, and Amazon Bedrock for the open-weights
path, building on [ADR-0012](0012-provider-source-activation-boundary.md)).
**Live commercial activation and production routing boundaries remain strictly
enforced:** this delegated acceptance does not constitute legal sign-off or
approve any provider terms; every vendor route stays disabled by default until
its pending terms-review request in
[provider-terms/README.md](../governance/provider-terms/README.md) is replaced
by an authorized completed terms-review record (#326, #856), live capability
conformance passes, and an authoritative activation review is committed in the
model registry.

## Consequences

- **Positive:** verifier turns can always choose a different vendor from the
  producer; the gateway has a credible fallback list; E06 has a settled second
  vendor target (OpenAI API) and open-weights target (Amazon Bedrock).
- **Negative:** two commercial contracts and two retention configurations must be
  maintained; Bedrock Region coverage constrains the open-weights path.
- **Follow-ups:** complete authorized terms reviews for each pending route
  (#326, #856); complete live conformance and registry activation gates before
  enabling any route; maintain the consumer subscription runtime ban
  (`CTR-REQ-031`).
- **Reversibility:** replacing a vendor is a gateway configuration plus a conformance
  run and a superseding ADR, though changing the cross-vendor pair also changes
  evaluation baselines.

## Evidence

- `planning/requirements.md` CTR-REQ-054 and CTR-REQ-031.
- [ADR-0012](0012-provider-source-activation-boundary.md): separates disabled-by-default
  adapter source from live provider activation.
- Pending provider-terms evidence requests (**UNREVIEWED — ACTIVATION DENIED**,
  tracked under #326 and #856; indexed in
  [provider-terms/README.md](../governance/provider-terms/README.md)):
  - [anthropic-api.pending.md](../governance/provider-terms/anthropic-api.pending.md)
  - [openai-api.pending.md](../governance/provider-terms/openai-api.pending.md)
  - [bedrock-open-weights.pending.md](../governance/provider-terms/bedrock-open-weights.pending.md)
- Completed provider terms reviews (#326, #856) are **not yet recorded**; live
  provider activation remains gated on authorized legal/owner terms review and
  registry activation.

## Approval

| Date       | Actor                                              | Action                                                                                                                                                                          |
| ---------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11-02 | Goal orchestrator                                  | Proposed with recommended default                                                                                                                                               |
| 2026-12-07 | Engineering agent, under explicit owner delegation | Accepted launch-provider architecture (Anthropic API, OpenAI API, Bedrock open weights; per ADR-0012/#1233 precedent); live terms review (#326, #856) and activation stay gated |
