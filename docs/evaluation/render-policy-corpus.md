# InfraSentry render-policy corpus v1

[`render-policy-corpus-v1/corpus.json`](../../fixtures/evaluation/render-policy-corpus-v1/corpus.json)
contains fictional normalized Helm render identities, Conftest observations and
hand-authored expected fail/warn labels. The focused test sends the templates
through `projectHelmRenderInventory`, then constructs the Conftest inventory from
the projected source document coordinates and resource identities before calling
`projectConftestResourceEvidence`. The templates and observations are deliberately
ordered differently. Two ConfigMaps share a name across namespaces, and fail/warn
labels bind both the rule and the exact resource coordinate.

The replay checks four labeled fail/warn outcomes: 4 true positives, 0 false
positives and 0 false negatives (precision 1, recall 1). A deliberate label move
produces 3 true positives, 1 false positive and 1 false negative (precision 0.75,
recall 0.75). Pass and skip are asserted separately. An identical repeated outcome
is deduplicated, an opposing duplicate becomes a conflict, a stale policy revision
is rejected, and a stale document coordinate produces an unmatched-resource
diagnostic without transferring the finding to the current document identity.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/render-policy-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

This is an offline replay of normalized inputs. It does not execute Helm, Conftest
or policy code and does not establish live execution provenance. The local
projection and labeled-measurement portions of the InfraSentry evaluation request
are covered. Seeded cases in the companion evaluation repository, an owner-approved
per-agent quality floor and a regression gate remain open for the evaluation and
policy owners; no external dataset or quality floor is changed here.
