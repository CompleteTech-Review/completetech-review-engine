# 0003 — APPROVE capability in v1

- **Status:** Accepted
- **Date:** 2026-11-02
- **Owner:** CompleteTech LLC
- **Supersedes:** none
- **Superseded by:** none
- **Tracking issue:** #249

## Context

A GitHub review can be a comment, an approval or a request for changes. An approval
from an automated reviewer can satisfy branch protection and let code merge without
a human decision. The product's evidence model is strong, but a wrong approval is
worse than a missed comment.

The manifest default is no APPROVE in v1: COMMENT reviews plus a required aggregate
check (§16, CTR-REQ-055).

## Decision drivers

- An automated approval changes who is accountable for a merge.
- `model_inferred` findings cannot block by default, so an approval could overstate
  certainty.
- A required aggregate check gives teams a gate without delegating the human
  approval.
- Opt-in approval governance (§16) exists for teams that accept the risk.

## Options considered

| Option                                                 | Benefits                                | Costs and risks                                                                   |
| ------------------------------------------------------ | --------------------------------------- | --------------------------------------------------------------------------------- |
| No APPROVE in v1; COMMENT + required check             | Conservative; human remains accountable | Teams must configure the check as required                                        |
| APPROVE opt-in with path scoping and dismissal on push | Stronger automation                     | Misconfiguration can approve unreviewed code; needs audit and dismissal machinery |
| APPROVE by default                                     | Lowest friction                         | Unacceptable for the launch market                                                |

## Decision

Ship **no APPROVE capability in v1**. Publish COMMENT reviews and one aggregate
check, which teams must configure as required. Tenant configuration alone cannot
enable APPROVE in v1. A later capability requires a new ADR and security review,
then explicit organization opt-in, path scoping, dismissal or supersession on new
pushes, and an audit record. This retains CTR-REQ-029's safeguards; the unavailable
original §16 text has not been verified here.

Accepted on 2026-11-18 as the current campaign engineering decision under the
owner's explicit delegation to the engineering agent. This confirms the existing
conservative default; it is not a historical human signature, publisher test result
or authorization to activate approvals. Runtime enforcement and the publisher
acceptance tests remain separate work.

## Consequences

- **Positive:** the product never satisfies a required human approval by accident.
- **Negative:** teams that want a fully automated gate must configure the aggregate
  check as required.
- **Follow-ups:** document the required-check setup (#751); keep the approval
  governance design for a later ADR.
- **Reversibility:** enabling approval later is additive but requires a security
  review and a new ADR.

## Evidence

- [Requirements](../../planning/requirements.md): CTR-REQ-055 and CTR-REQ-029.
- [Replacement engineering contract](../spec/replacement-contract-v1.md), policy
  and publication boundary: default COMMENT, failure cannot become approval, and
  approval governance does not prove implementation or recover §16.
- Publisher test requirement: the default configuration never approves (#785).

## Approval

| Date       | Actor                                              | Action                                                                                                    |
| ---------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 2026-11-02 | Goal orchestrator                                  | Proposed with recommended default                                                                         |
| 2026-11-18 | Engineering agent, under explicit owner delegation | Accepted no APPROVE capability in v1; COMMENT plus required aggregate check; later approval remains gated |
