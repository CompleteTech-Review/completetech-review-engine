# Helm StatefulSet claim template drift corpus v1

`fixtures/evaluation/helm-stateful-claim-template-drift-v1/corpus.json` is an offline replay for `inspectHelmStatefulClaimTemplateDrift`. It covers a coordinated claim template and mount rename, container reordering, an unaffected same-name StatefulSet in another namespace, scale-only changes, disjoint ordinal ranges, duplicate mount identities, and incomplete renders.

The local corpus replay matches one exact defect witness: precision **1.00** and recall **1.00** (one true positive, no false positives, no false negatives). Two cases are unscored because their evidence is ambiguous or incomplete. Scoring compares workload namespace and name, container, mount path, both claim template names, affected ordinal interval, and both template locations. This score describes only the authored normalized snapshots and static comparison; it does not verify actual PVC bindings, data loss, Helm execution, or rollout success.

Replay with one worker:

```bash
pnpm --filter @ctr/evidence exec vitest run test/helm-stateful-claim-template-drift.test.ts --maxWorkers=1
```

The comparison is bounded to 1,000 templates and 10,000 rendered documents per revision. Explicit replica counts are required to identify overlapping ordinal intervals. Owner decisions about external evaluation floors and release policy remain open; external evaluations, release floors, and runtime exports are unchanged.
