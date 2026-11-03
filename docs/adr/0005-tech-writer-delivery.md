# 0005 — Tech Writer delivery

- **Status:** Proposed
- **Date:** 2026-11-02
- **Owner:** CompleteTech LLC
- **Supersedes:** none
- **Superseded by:** none
- **Tracking issue:** #865

## Context

The Tech Writer planner interviews a user, drafts a scope, verifies it and, after
approval, creates labels, issues, milestones and Project items. It needs write
permissions the review app must not hold. Shipping it with the reviewer would widen
the review app's blast radius and delay the review launch.

The manifest default is delivery in **M4** as an optional, separate planner app
(§19, CTR-REQ-057).

## Decision drivers

- The review app must hold no issue, milestone or Project write permission
  (CTR-REQ-034).
- The planner's approval gate and read-back are substantial work.
- The review product can launch without the planner, but the planner is part of the
  paid v1 story.
- A separate app lets security review each permission set independently.

## Options considered

| Option                        | Benefits                            | Costs and risks                               |
| ----------------------------- | ----------------------------------- | --------------------------------------------- |
| Separate planner app in M4    | Least privilege; independent review | Two Apps to operate; later delivery           |
| Planner inside the review app | One App to install                  | Violates the review app's permission boundary |
| Defer the planner past v1     | Smaller launch                      | Removes a planned paid capability             |

## Decision

Deliver the Tech Writer as an **optional, separate GitHub App in M4**. The review app
never receives issue, milestone or Project write permissions. The planner writes only
after an approval bound to a specific draft version and reads back every object.

## Consequences

- **Positive:** the review app's permission set stays minimal; security review is
  separable.
- **Negative:** M4 is later than the review launch and requires a second App
  registration and listing narrative.
- **Follow-ups:** if the milestone changes, publish a new manifest version and record
  it here; keep the planner documented as included in the plan (#733).
- **Reversibility:** moving delivery earlier is possible, but not by merging the two
  Apps; the permission boundary is not negotiable.

## Evidence

- `planning/requirements.md` CTR-REQ-057 and CTR-REQ-034.
- Manifest places planner work in M4.

## Approval

| Date       | Actor             | Action                            |
| ---------- | ----------------- | --------------------------------- |
| 2026-11-02 | Goal orchestrator | Proposed with recommended default |
