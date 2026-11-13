# 0002 — Launch providers for platform-managed inference

- **Status:** Proposed
- **Date:** 2026-11-02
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

This decision is **Proposed** and does not authorize implementation until the owner
accepts it and a terms-review record exists for each provider (#856).

[ADR-0011](0011-provider-source-activation-boundary.md) records a later delegated
engineering exception permitting disabled-by-default adapter source and owned
protocol tests. It does not accept this launch proposal or any provider terms;
actual activation remains subject to the authoritative registry/terms gate.

## Consequences

- **Positive:** verifier turns can always choose a different vendor from the
  producer; the gateway has a credible fallback list.
- **Negative:** two commercial contracts and two retention configurations must be
  maintained; Bedrock Region coverage constrains the open-weights path.
- **Follow-ups:** record provider terms (#856); implement the second vendor in E06;
  add conformance cases for each route.
- **Reversibility:** replacing a vendor is a gateway configuration plus a conformance
  run, but changing the cross-vendor pair also changes evaluation baselines.

## Evidence

- `planning/requirements.md` CTR-REQ-054 and CTR-REQ-031.
- Provider terms review is **not yet recorded**; this is an explicit gap.

## Approval

| Date       | Actor             | Action                            |
| ---------- | ----------------- | --------------------------------- |
| 2026-11-02 | Goal orchestrator | Proposed with recommended default |
