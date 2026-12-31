# Custom DAG revision cutover

`packages/core/test/custom-dag-revision-cutover.test.ts` exercises
`runCustomWorkflowSmoke` across two separately approved revisions of a synthetic
tenant DAG derived from [workflow-custom-v1.json](../examples/workflow-custom-v1.json).
No production code, approval service, or policy behavior is changed.

## Fixtures

Both revisions use tenant `tenant-a`, workflow key `fixture-custom`, schema version
`1`, and the exact same node IDs: `start`, `fork`, `alpha`, `beta`, `join`, and
`finish`. Both convert `alpha` and `beta` to `specialist_agent` nodes so that
`requiredSpecialists` pins are enforced on the digest-verified graph.

| Revision | Version | `beta.dependsOn` | `alpha` manifest pin | `beta` manifest pin |
| -------- | ------- | ---------------- | -------------------- | ------------------- |
| `rev1`   | `1`     | `["fork"]`       | `1.2.3`              | `2.3.4`             |
| `rev2`   | `2`     | `["alpha"]`      | `1.3.0`              | `2.4.0`             |

In `rev1`, `alpha` and `beta` are parallel siblings under `fork`. In `rev2`, `beta`
depends on `alpha`, while `join` remains a consensus node depending on both `alpha`
and `beta`. Each revision has its own deterministic SHA-256 content digest,
identity, caller-supplied approval, and `requiredSpecialists` list.

## Expected traces and terminal results

| Revision | Branch        | Execution trace                          | Outcome     | `replay.completed`                       | `replay.prevented`   |
| -------- | ------------- | ---------------------------------------- | ----------- | ---------------------------------------- | -------------------- |
| `rev1`   | `clean`       | `start, fork, alpha, beta, join, finish` | `succeeded` | `alpha, beta, finish, fork, join, start` | _(none)_             |
| `rev1`   | `alpha-fails` | `start, fork, alpha, beta`               | `failed`    | `alpha, beta, fork, start`               | `finish, join`       |
| `rev1`   | `beta-fails`  | `start, fork, alpha, beta`               | `failed`    | `alpha, beta, fork, start`               | `finish, join`       |
| `rev2`   | `clean`       | `start, fork, alpha, beta, join, finish` | `succeeded` | `alpha, beta, finish, fork, join, start` | _(none)_             |
| `rev2`   | `alpha-fails` | `start, fork, alpha`                     | `failed`    | `alpha, fork, start`                     | `beta, finish, join` |
| `rev2`   | `beta-fails`  | `start, fork, alpha, beta`               | `failed`    | `alpha, beta, fork, start`               | `finish, join`       |

Because `beta` is independent of `alpha` in `rev1`, `alpha` failing still allows
`beta` to run. In `rev2`, `beta` depends on `alpha`, so `alpha` failing prevents
`beta`, `join`, and `finish`.

## Resumption and cross-input checks

- **Original-pin resumes:** For every branch above, valid partial ledgers captured
  at every proper prefix of the completed run resume under that revision's own pin.
  Only the remaining nodes execute in sorted-ready dependency order, terminal
  outcome and replay classification match the uninterrupted run, and the caller's
  partial ledger is not mutated.
- **Sibling-first resume on `rev1`:** A partial ledger containing `start`, `fork`,
  and `beta` succeeds under `rev1` and executes only `alpha, join, finish` on the
  clean branch (or `alpha` only when `alpha` fails, preventing `finish` and `join`).
- **Crossed inputs rejected before handler activity:**
  - Approval from the other revision (`Approval scope does not match requested tenant and document identity`)
  - Document bytes from the other revision (`Workflow content digest mismatch`)
  - Identity from the other revision (`Approval scope does not match requested tenant and document identity`)
  - `requiredSpecialists` pins from the other revision (`Required specialist pin is missing or conflicting: alpha`)
  - Partial or failed completion ledger from the other revision (`Workflow pin does not match completion ledger`)
  - Cross-tenant request (`tenant-b` with `tenant-a` approval)
- **Same-version byte changes rejected before handler activity:** Appending a
  trailing newline to `rev1` or minifying `rev2` (same version and parsed graph,
  different UTF-8 bytes and SHA-256 digest) rejects with
  `Workflow content digest mismatch`. Re-pinning and re-approving the altered
  same-version bytes still rejects the original `rev1` partial ledger with
  `Workflow pin does not match completion ledger`.
- **Re-pinned dependency violation rejected before handler activity:** Re-pinning
  the `rev1` sibling-only ledger (`start, fork, beta`) to `rev2`'s identity still
  rejects with `Completion requires successful predecessors` because `beta` now
  depends on `alpha`.

## Limits

This suite is an offline smoke test with synthetic, caller-supplied approvals,
identities, bytes, and required specialist lists. It does not prove:

- Authenticated tenant approval issuance, revocation, or persistence.
- Production policy enforcement, role checks, or ADR approval for activating custom
  DAGs (see #454 / `needs:adr`).
- Real durable workflow dispatch, Temporal replay, concurrency coordination, or
  side-effect-free handler guarantees.
- Coverage of the full corpus smoke set or vendor/model execution.
