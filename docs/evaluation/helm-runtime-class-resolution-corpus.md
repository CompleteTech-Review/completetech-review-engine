# Helm RuntimeClass resolution corpus v1

`fixtures/evaluation/helm-runtime-class-resolution-v1/corpus.json` holds four independently labeled synthetic cases for `validateHelmPodRuntimeClassLinks`. The clean case resolves a rendered cluster scoped `RuntimeClass` for a Pod, Deployment template, and nested CronJob template in three namespaces; an omitted class and a same named ConfigMap are controls. Removing that class yields four missing links, including the separate `ghost` reference. Supplying `sandbox` through the explicit external inventory resolves the three shared references and leaves only the Deployment's `ghost` reference missing.

Labels match one to one on template path, document index, workload kind and name, namespace, pod spec location, and class name. The ordering check compares semantic workload identity, template path, pod spec location, and class name after reversing template and document order; document indexes are allowed to change with input order. The incomplete external inventory case carries one `unresolved-runtime-class` diagnostic and no missing finding, following the validator contract that a missing finding requires complete render and external inventory evidence. An incomplete render itself reports `render-incomplete` without inspecting workload links.

Across the complete evidence cases, the implementation produced 5 true positives, 0 false positives, and 0 misses: local precision is 5/(5+0) = 1 and local recall is 5/(5+0) = 1. The clean case produced 0 false positives. The incomplete case is excluded from those finding denominators because unresolved is an uncertainty diagnostic, not a missing-class prediction. The real implementation is exercised in Vitest. These are local synthetic checks of normalized input, not Helm execution, cluster verification, agent quality, production prevalence, or an evaluation floor. The validator does not inspect unsupported workload kinds or prove RuntimeClass handler availability on nodes.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/helm-runtime-class-resolution-corpus.test.ts --maxWorkers=1 --reporter=verbose
```
