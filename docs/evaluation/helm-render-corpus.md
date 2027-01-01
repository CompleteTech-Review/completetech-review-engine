# InfraSentry rendered Helm inventory evaluation

This offline v1 corpus evaluates `projectHelmRenderInventory` and
`compareHelmResourceLoss` using fictional chart identities and normalized resource
records. The labels in `fixtures/evaluation/helm-render-corpus-v1/corpus.json` were
written from the case descriptions and before/after resource identities; they are
not copied from comparator output. The test requires the exact case ID set and
matches observations to labels one at a time by API version, kind, name and
namespace. A duplicate observation cannot consume the same label twice, and the
label perturbation check proves that a wrong resource identity scores as a false
positive and a miss.

| Case                            | Expected result           | Coverage                                            |
| ------------------------------- | ------------------------- | --------------------------------------------------- |
| `multi-document-template-loss`  | One Pod loss              | Multiple documents in one template and removal      |
| `moved-and-restored-resources`  | No losses                 | Template and document movement; a restored resource |
| `namespace-specific-removal`    | One green Deployment loss | Namespace is part of identity                       |
| `incomplete-render-unavailable` | No losses; unavailable    | Incomplete rendering is excluded from loss evidence |

The three comparable complete pairs contain two expected losses and two observations:
TP 2, FP 0, misses 0, precision 1.0 and recall 1.0. One additional incomplete pair
is recorded as unavailable and excluded from both metric denominators. These are
small synthetic corpus scores, not a production quality floor or evidence of live
Helm behavior.

Separate test cases verify that validation for a different chart is rejected,
validation from a stale render revision is rejected before projection, and moving
resources or reordering template inputs does not change identity matching. A
rejected validation call returns no inventory, so it cannot create clean evidence.

Run the focused evaluation with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/helm-render-corpus.test.ts
```

No Helm command, cluster, GitHub access, or external service is used. This
measurement does not set a quality floor, add companion data, or change CI policy;
those decisions remain open for the project owner and the broader evaluation/CI
work.
