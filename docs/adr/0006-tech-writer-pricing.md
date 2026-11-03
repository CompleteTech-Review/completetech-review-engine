# 0006 — Tech Writer pricing

- **Status:** Proposed
- **Date:** 2026-11-02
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
charged. The formula is published alongside the review-unit formula.

This is a **Proposed** default; the owner may change the bands or include the planner
in a plan without a separate quote.

## Consequences

- **Positive:** the customer sees a stable price and the business is insulated from
  short-term token price changes.
- **Negative:** very large sessions may be unprofitable; the bands need a cost review
  after the first ten sessions.
- **Follow-ups:** publish the formula (#878 covers the review quote; planner quote is
  part of #866); measure actual cost per band before general availability.
- **Reversibility:** changing published prices requires notice and a new ADR; the
  mechanism (quote before start) does not change.

## Evidence

- `planning/requirements.md` CTR-REQ-058 and CTR-REQ-032.
- No session cost data exists yet; the bands are a proposed starting point, not a
  measured price.

## Approval

| Date       | Actor             | Action                            |
| ---------- | ----------------- | --------------------------------- |
| 2026-11-02 | Goal orchestrator | Proposed with recommended default |
