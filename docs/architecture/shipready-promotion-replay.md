# ShipReady staged promotion replay

`packages/review/test/shipready-promotion-replay.test.ts` replays
`collectShipReadyEnvironmentHealth` across successive deployment rosters using
injected readers, deferred completion order, and a controlled clock.

## Health versus provenance

The assessor keeps artifact provenance, release evidence inventory, and runtime
deployment health as independent signals scoped to each environment's current
`installationId`, `repositoryId`, `headSha`, and expected `artifactDigest`:

- **Provenance** (`verified`, `failed`, or `unknown`) reflects the
  caller-supplied verification result for the exact review scope and artifact
  digest. Verified provenance does not imply a deployment is current or healthy.
- **Release evidence** (`present`, `missing`, or `unknown`) reflects whether
  each required item is present in the caller's inventory for that scope and
  digest. An absent item is `missing` only when the inventory is marked
  complete; when incomplete, it is `unknown`.
- **Health** (`healthy` or `unhealthy` with `evidenceLevel: 'runtime_verified'`,
  or `unknown` with `evidenceLevel: null`) reflects only a fresh observation
  from that environment's reader matching the requested environment, scope, and
  artifact digest. A stale timestamp, wrong head SHA (including a rollback to
  the original digest under a different head), or delayed old observation leaves
  health `unknown` with `evidenceLevel: null`.

Because these signals are evaluated independently:

- Verified provenance with complete release evidence can still produce `unknown`
  health when an observation is stale or does not match the current head SHA.
- Valid, fresh health labeled `runtime_verified` can coexist with `unknown`
  provenance or incomplete (`unknown`) release evidence.

## Replay guarantees and non-goals

Each call evaluates its own roster independently and returns environments sorted
by name regardless of input order or reader completion order. Earlier replay
results are preserved unchanged across subsequent promotions and rollbacks.

These replay tests use synthetic offline inputs only. They do not configure
deployments, define rollout or release-gate policy, contact live APIs, or
verify real signatures or authorization grants.
