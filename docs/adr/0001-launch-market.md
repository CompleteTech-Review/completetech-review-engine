# 0001 — Launch market

- **Status:** Proposed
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

The M1 default presets emphasize security, data, dependency and release risk. The
first evaluation corpus is drawn from those disciplines. A broader go-to-market
waits until the M2 provider and M3 agent gates are green.

## Consequences

- **Positive:** the agent set, evaluation corpus, listing and security work share one
  buyer definition.
- **Negative:** the sales cycle is longer and the security review is mandatory before
  launch.
- **Follow-ups:** confirm M1 agent selection against this market; keep the listing
  claims within measured quality (#727).
- **Reversibility:** changing the launch market before M3 requires a new ADR and a
  re-tuned default preset; after launch it also requires a migration note.

## Evidence

- `planning/requirements.md` CTR-REQ-053.
- Manifest exception: the 06 Roadmap is absent, so the launch market remains a
  proposed default rather than a reconciled roadmap decision.

## Approval

| Date       | Actor             | Action                            |
| ---------- | ----------------- | --------------------------------- |
| 2026-11-02 | Goal orchestrator | Proposed with recommended default |
