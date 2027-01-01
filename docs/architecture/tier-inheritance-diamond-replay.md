# Tier inheritance diamond replay

`packages/model-registry/test/tier-inheritance-diamond-replay.test.ts` replays
scoped tier readback through `validateTierReadback` when two agents share an
organization fallback and one agent also carries a repository override.

## Scenario

- Tenant `tenant-1`, organization `org-1`, repository `repo-a`.
- `agent-alpha` and `agent-beta` both reference the organization fallback for
  `deep` (`org-deep-map@1`) in the shared base topology, while `agent-alpha`
  overrides `deep` at the repository scope with `repo-deep-override@2`.
- Each agent has its own agent-scoped `verify` mapping (`alpha-verify-map@1` and
  `beta-verify-map@1`), checked independently under the `deep` / `verify` vendor
  pair rule.
- Before returning `agent-alpha`'s `deep` override back to inheritance, both
  groups validate cleanly with distinct canonical identities and distinct
  provider fingerprints.
- Returning only `agent-alpha`'s `deep` override to `org-deep-map@1` triggers a
  canonical model identity collision (`shared-model`) between `deep-org-alias@1`
  and `alpha-verify-alias@1`, even though their provider fingerprints differ.
- A distinct-model control (`org-deep-control-map@1` resolving to
  `control-deep-model`) succeeds both before and after returning to inheritance.

## Checks covered

- Replaying both independent groups before and after moving only one override
  back to the inherited organization pin.
- Rejecting the canonical model collision caused specifically by that return to
  inheritance, contrasted with the passing distinct-model control.
- Reading the unaffected sibling (`agent-beta`) alone still succeeds.
- Old pins (`repo-deep-override@2`) remain reproducible after the rollback replay.
- `sourceScope` provenance and frozen scope objects survive group reordering
  (`agent-alpha`, `agent-beta` vs `agent-beta`, `agent-alpha`).
- A wrong owner revision (missing revision `@2` when only `@1` exists, or
  ownership assigned to sibling `repo-b`) fails with
  `Invalid tier mapping readback` before `getTierMapping` is called.

Selection precedence, authorization checks, and registry persistence are left
unchanged.

## Replay command

```bash
pnpm --filter @ctr/model-registry exec vitest run test/tier-inheritance-diamond-replay.test.ts --maxWorkers=1
```

## Evidence limits

This suite uses a local in-memory versioned mapping store and synthetic
ownership and model identity inventories. It does not prove database
persistence, live authorization enforcement, precedence resolution across
scopes, or concurrent inventory updates. Production validation still requires
authoritative ownership/identity composition and an authorized activation path.
No Docker, Postgres, Temporal, or S3 integration tests are run by this replay.
