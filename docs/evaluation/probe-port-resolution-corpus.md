# Helm named probe port resolution corpus v1

`fixtures/evaluation/probe-port-resolution-corpus-v1/corpus.json` contains seven synthetic rendered-template cases. Expected labels are authored in the fixture independently of `projectHelmNamedProbePorts` and identify the template path, document index, workload kind and name, declaring container, probe kind, target name, and finding status. The cases cover a sibling-only port, a corrected declaration on the probed container, duplicate names, omitted port inventory, explicitly empty inventory, all three probe kinds across distinct documents, and a failed render. The sibling's port does not resolve the app's target. Omitted inventory is `missing`; empty inventory and a nonmatching sibling inventory are `unknown`; duplicate declarations are `ambiguous`.

The test requires the exact seven case IDs and matches every finding one to one using its full identity and status. Among complete-render cases, the independently expected finding inventory has 7 labels. The implementation produced 7 true positives, 0 false positives, and 0 misses: local precision is 7/(7+0) = 1 and local recall is 7/(7+0) = 1. The corrected declaration is a clean case with no expected findings. A separate one-to-one scorer check demonstrates that a repeated actual label cannot earn a second true positive and is counted as a false positive when surplus.

The failed render is one unavailable case. It produces no observations or findings and carries a render-unavailable diagnostic; it is kept outside the clean-case and precision/recall denominators. These are local synthetic checks of normalized render evidence, not Helm execution, agent quality, production prevalence, or an evaluation floor. No quality target or CI gate is set.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/probe-port-resolution-corpus.test.ts --maxWorkers=1 --reporter=verbose
```
