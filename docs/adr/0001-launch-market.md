# 0001 — Launch market

- **Status:** Accepted
- **Date:** 2026-11-02
- **Owner:** CompleteTech LLC
- **Supersedes:** none
- **Superseded by:** none
- **Tracking issue:** #247

## Context

The launch market determines which specialist agents lead the default presets,
which evidence tiers matter, what the listing says, and which compliance
obligations apply. Deferring the decision stalls the M1 agent choice and the
marketplace narrative.

The manifest default is security-sensitive and regulated engineering teams
(§1, §1A).

## Decision drivers

- The review product's differentiator is evidence-backed review, which matters most
  where review evidence is audited.
- Regulated buyers require tenant isolation, retention control and audit trails.
- A narrow launch market keeps the default agent set and evaluation corpus focused.
- A broad launch would spread the evaluation floor across incompatible buyer needs.

## Options considered

| Option                                             | Benefits                                       | Costs and risks                                                |
| -------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------- |
| Security-sensitive and regulated engineering teams | Strong fit for evidence and audit; clear buyer | Longer security review; stricter data-handling requirements    |
| All GitHub teams                                   | Larger addressable market                      | Diluted messaging; agent presets cannot be tuned for one buyer |
| Open-source maintainers only                       | Cheap adoption                                 | Low willingness to pay; different evidence needs               |

## Decision

Launch for **security-sensitive and regulated engineering teams**.

Confirm the M1 design selection already recorded in the manifest:

| Specialist        | Launch-market purpose                                     |
| ----------------- | --------------------------------------------------------- |
| 10 ThreatSentinel | Security and threat modeling; dedicated rather than fused |
| 21 SupplyShield   | Dependency and supply-chain risk                          |
| 18 PipelineGuard  | CI/CD and deployment risk                                 |
| 16 TestPilot      | Testing and quality assurance                             |
| 30 ShipReady      | Deterministic policy gate rather than a model verdict     |

Confirm the conservative default preset policy for this market: preserve mandatory
disciplines, use Tier 0 evidence for the M1 slice, keep `model_inferred` findings
advisory, and publish COMMENT reviews plus the aggregate check under
[ADR 0003](0003-approve-capability.md). The first evaluation corpus must cover the
five disciplines above. Later presets cannot remove mandatory work or weaken
inherited policy. A broader go-to-market waits until the M2 provider and M3 agent
gates are green.

This confirms design scope, not installed presets or completed specialists. The
manifest schedules the full preset library (`CTR-E13-F04`) in M2; schema examples
are illustrative references, not executable presets. Specialist manifests, tools,
evaluation floors and the M1 exit gate still require their own evidence.

Accepted on 2026-11-18 as the current campaign engineering decision under the
owner's explicit delegation to the engineering agent. This is a current delegated
acceptance, not a historical human signature or security/compliance acceptance.

## Consequences

- **Positive:** the agent set, evaluation corpus, listing and security work share one
  buyer definition.
- **Negative:** the sales cycle is longer and the security review is mandatory before
  launch.
- **Follow-ups:** implement and evaluate the confirmed M1 selection; keep the listing
  claims within measured quality (#727). Human security acceptance and launch
  gates remain required.
- **Reversibility:** changing the launch market before M3 requires a new ADR and a
  re-tuned default preset; after launch it also requires a migration note.

## Evidence

- [Requirements](../../planning/requirements.md): CTR-REQ-053 and CTR-REQ-025.
- [Manifest](../../planning/manifest.yaml): M1 milestone and
  `CTR-E12-F02-T01` through `CTR-E12-F06-T01` define the five-specialist slice;
  `CTR-E13-F04` schedules the preset library in M2.
- [Repository policy contract](../architecture/repository-policy.md) preserves
  mandatory agents and rejects relaxed inherited constraints;
  [agent manifest contract](../architecture/agent-manifest-contract.md) states the
  limits of preset references and examples.
- [Source register](../governance/03-register.md): original sources and the 06
  Roadmap remain absent. This decision settles the launch-market question under
  delegation; it does not reconcile the roadmap or close the source-import gap.

## Approval

| Date       | Actor                                              | Action                                                                                                                                   |
| ---------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11-02 | Goal orchestrator                                  | Proposed with recommended default                                                                                                        |
| 2026-11-18 | Engineering agent, under explicit owner delegation | Accepted existing market, M1 specialist selection and conservative preset design policy; runtime and security acceptance remain separate |
