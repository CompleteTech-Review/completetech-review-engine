# Autoscaler policy bounds corpus v1

This offline evaluation corpus contains fictional `autoscaling/v2`
HorizontalPodAutoscaler revisions authored for this evaluation. Its labels were
written independently from the assessor output and identify the finding code,
repository file, scaling direction, and offending policy index when applicable.
Each observation can match at most one expected label per case.

The paired broken revision has two HPAs. The payments HPA has a scaleUp
stabilization window above the documented maximum and a scaleDown policy period
above its maximum; the catalog HPA supplies valid controls. The next revision
corrects scaleUp while leaving the scaleDown period defect visible. A further
revision corrects both directions and exercises window endpoints 0 and 3600,
policy period endpoints 1 and 1800, integer value endpoints 1 and 2147483647,
mixed Pods and Percent policies, and a valid Percent value above 100. A separate
case covers independently disabled directions and omitted optional fields.
None of the cases assumes cluster defaults.

Run the focused evaluation with:

```bash
pnpm --filter @ctr/review exec vitest run test/autoscaler-policy-bounds-corpus.test.ts --maxWorkers=1
```

The test scores exact file/code/direction/policy-index identities one to one.
Across the four authored cases, expected results are 3 true positives, 0 false
positives and 0 false negatives (precision 1.0, recall 1.0). Mutation examples
show that replacing a label yields one false positive and one false negative,
while duplicating a valid observation yields one false positive.

All findings retain `model_inferred` attribution. This measures the bounded
offline helper against these authored examples only. It does not establish
runtime Kubernetes behavior, deployment validity, cluster-default behavior,
quality floors, CI policy, or performance under load; broader corpus coverage
and any owner-set floor remain open.
