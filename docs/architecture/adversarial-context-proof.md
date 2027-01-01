# Adversarial turn-context proof

[`adversarial-context-proof.test.ts`](../../packages/review/test/adversarial-context-proof.test.ts)
exercises the existing offline `runAdversarialWorkflowSmoke` runner with handlers
that construct real turn contexts through `buildWorkflowTurnContext` instead of
returning fixed votes without inspecting their inputs. Production graph
definitions, arbitration policy, provider selection, and storage are unchanged.

## What is demonstrated

- **Real turn context construction and byte recording:** Each run creates a
  synthetic `ctr-shared-pr-context-v1` base artifact bound to its tenant, run,
  and head SHA. The primary handler builds a `continued` context with an
  explicit `modelRevision` and private transcript marker. The challenger handler
  builds a `findings-only` context carrying only the shared base and strict
  finding record (no transcript), plus its own separate `continued` context with
  a distinct `modelRevision` and history marker. Every handler records the exact
  UTF-8 bytes it receives from the runner (and the bytes produced by
  `buildWorkflowTurnContext`, matching the reported `byteLength`).
- **Counterevidence examination without transcript inheritance:** The challenger
  reads companion counterevidence through `createSnapshotRetrieval` and derives
  its vote from what it actually finds. Its `findings-only` context carries the
  bound finding and shared base while omitting the primary's private transcript
  marker and any `transcript` field. Its independent `continued` context also
  excludes the primary's private transcript.
- **Intended arbiter handoff:** The arbiter records the `fixture`, `primary`,
  and `challenger` payloads delivered by the runner and verifies they match the
  intended assessments for that run. Confirmed verifier evidence produces
  `veto` (`reproduced_blocker`), and missing verifier evidence on a dissent
  produces `human_review` (`verifier_evidence_missing`). No publication authority
  is returned.
- **Interleaved run isolation:** Two runs (`alpha` and `beta`) over similar
  rounding changes with identical finding IDs (`rounding`) but different head
  bindings, run IDs, model revisions, private histories, and counterevidence are
  interleaved across all stages with deterministic deferred barriers (no timers
  or sleeps). All recorded bytes for each run are asserted to exclude every
  head SHA, run ID, history marker, model revision, and counterevidence needle
  from the other run.
- **Failure and edge outcomes using existing smoke contracts:**
  - Unavailable counterevidence (missing companion file or thrown read) produces
    `abstain`, completing with `not_disputed` / `no_dissent`.
  - A failed `buildWorkflowTurnContext` call (budget overflow) stops the graph
    with `status: 'incomplete'` at the failing node (`primary` or `challenger`),
    prevents downstream nodes, retains only prior valid assessments, and skips
    downstream handlers.
  - A conflicting challenger `findingId` stops the graph with
    `status: 'incomplete'` at `challenger`, omits the invalid challenger
    assessment, prevents `arbiter` and `end`, and never calls the arbiter.

## Run offline

```bash
pnpm --filter @ctr/review exec vitest run test/adversarial-context-proof.test.ts --maxWorkers=1
```

## Limits

These handlers are local in-process test code running against synthetic shared
bases and snapshots. They do not prove live provider execution, Temporal or
durable workflow orchestration, registry resolution, caller authentication,
real counterevidence search pipelines, or Product Spec v1.2 §14 parity (the
original spec remains unavailable).
