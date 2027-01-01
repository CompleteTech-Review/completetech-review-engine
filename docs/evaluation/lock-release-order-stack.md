# Lock release order stack

`compareLockReleaseOrderStack` compares caller-normalized before and after control-flow graphs. It tracks the ordered acquisition sites independently along each graph path and reports a release that removes an outer acquisition while another acquisition remains above it on the stack. Thus, a later release of every lock does not erase an earlier order violation. A diagnostic is emitted only when the same release and acquisition-site relationship was not reachable in the before graph.

The caller must provide stable node and acquisition-site identities, source locations, all relevant edges and entries, and explicitly confirm stack discipline for both snapshots. Acquisition sites declare reentrancy. Unknown reentrancy, a repeated non-reentrant acquisition, incomplete control flow, or exhausted node/edge/stack/state bounds returns `inconclusive`. Reentrant acquisitions are tracked as separate stack entries. Edges preserve branch exclusivity; cleanup paths are ordinary graph paths and are explored with the same stack state. Witnesses use breadth-first exploration and stable edge ordering to select a shortest deterministic path.

Results remain `model_inferred`. A release-order violation can be a correctness risk, but this comparator does not assert that a deadlock occurred and does not perform runtime or live integration checks. Its bounded graph walk is offline and uses no external services.

Run the focused test from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/lock-release-order-stack.test.ts --maxWorkers=1
```
