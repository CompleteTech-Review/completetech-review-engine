# 0005 — Tech Writer delivery

- **Status:** Accepted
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

Accepted on 2026-11-18 as the current campaign engineering delivery decision under
the owner's explicit delegation to the engineering agent. The existing M4 milestone
and separate-app scope are confirmed unchanged, so this decision requires no
manifest content change or new manifest version. Any later milestone or scope
change must follow [manifest change control](../governance/manifest-change-control.md)
with a new version and approval bound to its content.

This is a current delegated decision, not a historical human signature or evidence
that M4 has shipped. App registration, permission review, exact-draft approval,
write-and-read-back acceptance and the M4 exit gate remain separate work. Optional
installation does not grant the review app planner write permissions.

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

- [Requirements](../../planning/requirements.md): CTR-REQ-057, CTR-REQ-034 and
  CTR-REQ-052.
- [Manifest](../../planning/manifest.yaml): M4 milestone and `CTR-E19` planner
  scope; M4 exit requires write-access approval and full sandbox read-back.
- [Replacement engineering contract](../spec/replacement-contract-v1.md): separate
  App identities and live write access plus exact-draft approval before planner
  writes; this does not recover the missing original §19 or mockups.

## Approval

| Date       | Actor                                              | Action                                                                                                            |
| ---------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 2026-11-02 | Goal orchestrator                                  | Proposed with recommended default                                                                                 |
| 2026-11-18 | Engineering agent, under explicit owner delegation | Accepted unchanged M4 delivery as an optional separate planner App; activation and manifest-change gates retained |
