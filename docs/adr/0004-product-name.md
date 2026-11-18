# 0004 — Product and organization name

- **Status:** Accepted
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
organization and App owner. Fix the intended production names before publisher
verification:

| Surface             | Fixed name                    |
| ------------------- | ----------------------------- |
| Review GitHub App   | `CompleteTech Review`         |
| Planner GitHub App  | `CompleteTech Review Planner` |
| Marketplace listing | `CompleteTech Review`         |

Accepted on 2026-11-18 as the current campaign engineering naming decision under
the owner's explicit delegation to the engineering agent. This confirms the names
already proposed; it is not a historical human signature, legal/trademark clearance
or evidence that a name or slug is available, reserved, registered or live. Verify
availability and complete legal and publisher prerequisites before registration or
verification. An unavailable name requires an explicit follow-up decision.

## Consequences

- **Positive:** no migration of the existing organization, manifest or planning keys.
- **Negative:** the name is descriptive rather than distinctive; trademark clearance
  is still required.
- **Follow-ups:** confirm availability before publisher verification (#724);
  register the fixed production App names from their manifests (#858) only after
  the registration prerequisites are met.
- **Reversibility:** changing after verification requires a new org/App and listing,
  so this should be settled before #724.

## Evidence

- [Requirements](../../planning/requirements.md): CTR-REQ-056.
- [Manifest](../../planning/manifest.yaml): `defaults.org` and
  `defaults.project_title` use `CompleteTech-Review` and `CompleteTech Review`;
  `CTR-E22-F01-T02` separately requires production App registration.

## Approval

| Date       | Actor                                              | Action                                                                                                                                      |
| ---------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11-02 | Goal orchestrator                                  | Proposed with recommended default                                                                                                           |
| 2026-11-18 | Engineering agent, under explicit owner delegation | Accepted existing product, organization, production App and listing names as design choices; availability and external approvals unverified |
