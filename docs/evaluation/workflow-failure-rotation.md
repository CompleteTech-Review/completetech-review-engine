# Workflow failure rotation replay

`packages/evidence/test/workflow-failure-rotation.test.ts` replays a small
synthetic, offline history through `projectPipelineWorkflowOutcomeDelta`. Its
independent labels identify the workflow that recovers and the workflow that
starts failing, along with the contributing run's latest attempt, a pending
sibling run, a concurrent non-success run, and a truncated current read.

The baseline and current histories each contain one failure conclusion, but the
failure moves from the build workflow to the deploy workflow. The build workflow
has an observed successful current run; because the current read is truncated,
its overall classification remains incomplete. The deploy run's
attempt 2 (`timed_out`) supersedes its attempt 1 (`failure`); the separate
cancelled run remains independent and the pending sibling remains pending. The
projector identifies only the deploy workflow as newly failing, records its
run 220 attempt 2 as the contributor, and marks the current observation
incomplete. Against the independent workflow labels, precision is 1.0 and
recall is 1.0. Exchanging the deploy and build labels yields one false positive
and one miss (precision 0, recall 0).

## Focused command and local result

Run from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/workflow-failure-rotation.test.ts --maxWorkers=1
```

Local result: both replay cases pass. This offline fixture does not fetch live
GitHub Actions history or measure provider pagination and normalization.
