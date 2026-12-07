# 0006 — Tech Writer pricing

- **Status:** Accepted (delegated engineering decision)
- **Date:** 2026-11-02 (accepted 2026-12-07 under explicit owner delegation)
- **Owner:** CompleteTech LLC
- **Supersedes:** none
- **Superseded by:** none
- **Tracking issue:** #866

## Context

A planning session consumes model turns across an interview, specialist rounds, a
draft, verification and a write. The price must be understandable before the session
starts and must not depend on a model vendor's token price at the moment of purchase.

The manifest default is a fixed planning-unit quote per session based on interview
length (§20, CTR-REQ-058).

## Decision drivers

- The customer must see the quote before the session starts (CTR-REQ-032).
- A fixed quote is simpler than metering tokens and protects against provider price
  changes.
- The quote must cover the verifier tier and the write, not only the interview.
- The formula must be publishable next to the review-unit formula.

## Options considered

| Option                                      | Benefits                     | Costs and risks                                    |
| ------------------------------------------- | ---------------------------- | -------------------------------------------------- |
| Fixed quote per session by interview length | Predictable; easy to publish | Overpay for short sessions, underpay for long ones |
| Metered tokens plus a margin                | Cost-aligned                 | Unpredictable; exposes provider prices             |
| Flat subscription add-on                    | Simple                       | Does not scale with session size                   |

## Decision

Quote a **fixed number of planning units per session** before it starts, using these
interview-length bands:

| Interview length     | Planning units |
| -------------------- | -------------- |
| Up to 15 minutes     | 1              |
| 16–30 minutes        | 2              |
| 31–60 minutes        | 3              |
| More than 60 minutes | 4              |

The quote includes the specialist rounds, one verifier pass and one approved write.
A rewrite after a new draft version costs one additional unit. Unused units are not
charged. Consistent with [ADR-0005](0005-tech-writer-delivery.md) (which keeps
Tech Writer included in the paid plan as an optional separate App), this ADR
bills usage through these pre-session planning-unit quotes rather than a
separate flat subscription add-on. The formula is published alongside the
review-unit formula.

Accepted on 2026-12-07 as a delegated engineering decision under the owner's
explicit delegation to bind the pre-session quoting model and default interview
bands for E14 engineering implementation (`CTR-E14-F07-T01`). **Commercial and
billing boundaries remain enforced:** this delegated acceptance does not activate
live billing, publish commercial price schedules, or constitute legal/commercial
terms approval. The owner may adjust unit bands or plan inclusion via a
superseding ADR before general availability and must review measured session
economics after the first ten sessions.

## Consequences

- **Positive:** the customer sees a stable price, the business is insulated from
  short-term token price changes, and `CTR-E14-F07-T01` has a settled formula to
  implement alongside the review-unit quote.
- **Negative:** very large sessions may be unprofitable; the bands need a cost review
  after the first ten sessions.
- **Follow-ups:** implement the planning-unit quote (`CTR-E14-F07-T01`) and publish
  the formula alongside the review-unit quote (#878); measure actual cost per band
  and complete owner commercial/legal sign-off before general availability.
- **Reversibility:** changing published prices or bands requires notice and a new
  ADR; the mechanism (pre-session fixed quote before start) does not change.

## Evidence

- `planning/requirements.md` CTR-REQ-058 and CTR-REQ-032.
- No live session cost data exists yet; the bands are an accepted engineering
  starting point subject to pre-GA commercial and unit-economics review.

## Approval

| Date       | Actor                                              | Action                                                                                                                                                                  |
| ---------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11-02 | Goal orchestrator                                  | Proposed with recommended default                                                                                                                                       |
| 2026-12-07 | Engineering agent, under explicit owner delegation | Accepted fixed planning-unit quote formula and initial bands for E14 implementation (per ADR-0012/#1233 precedent); live commercial publication/billing remain separate |
