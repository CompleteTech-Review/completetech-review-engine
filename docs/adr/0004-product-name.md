# 0004 — Product and organization name

- **Status:** Proposed
- **Date:** 2026-11-02
- **Owner:** CompleteTech LLC
- **Supersedes:** none
- **Superseded by:** none
- **Tracking issue:** #250

## Context

The name appears in the GitHub App slug, the Marketplace listing, the npm package
scope, the documentation domain and customer contracts. Changing it after publisher
verification is expensive and may require re-verification.

The manifest default is **CompleteTech Review** in the **CompleteTech-Review**
organization (§38, CTR-REQ-056).

## Decision drivers

- The name must be available as a GitHub organization and App slug.
- It must not imply an endorsement the company does not have.
- It should survive the addition of the Tech Writer planner app.
- Existing repositories and the planning manifest already use `CompleteTech-Review`.

## Options considered

| Option                                    | Benefits                                              | Costs and risks                               |
| ----------------------------------------- | ----------------------------------------------------- | --------------------------------------------- |
| CompleteTech Review / CompleteTech-Review | Matches existing org and manifest; clear parent brand | Long slug; "Review" is generic                |
| A new product name                        | Distinctive                                           | Renaming org, App, packages, docs and listing |
| CompleteTech Code Review                  | Descriptive                                           | Longer and still generic                      |

## Decision

Use **CompleteTech Review** as the product name and **CompleteTech-Review** as the
organization and App owner. The GitHub App names are `CompleteTech Review` and
`CompleteTech Review Planner`; the Marketplace listing uses the product name.

## Consequences

- **Positive:** no migration of the existing organization, manifest or planning keys.
- **Negative:** the name is descriptive rather than distinctive; trademark clearance
  is still required.
- **Follow-ups:** confirm availability before publisher verification (#724); fix the
  production App names and listing name (#858).
- **Reversibility:** changing after verification requires a new org/App and listing,
  so this should be settled before #724.

## Evidence

- `planning/requirements.md` CTR-REQ-056.
- Existing repository and manifest use `CompleteTech-Review`.

## Approval

| Date       | Actor             | Action                            |
| ---------- | ----------------- | --------------------------------- |
| 2026-11-02 | Goal orchestrator | Proposed with recommended default |
