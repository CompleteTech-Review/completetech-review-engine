# Named container port defaults corpus v1

`fixtures/evaluation/named-port-defaults-corpus-v1/corpus.json` is a fixed,
offline replay corpus for `compareHelmContainerPortProtocols`. The seeded
workload includes UDP to omitted protocol transitions at unchanged port numbers,
an explicit TCP to omitted TCP-equivalent declaration, a number-only edit, the
same port name in sibling containers, and a duplicate named port that must be
reported as ambiguous and suppressed. Its templates are reordered between the
two renders. A separate clean case checks explicit and implicit TCP equivalence;
a failed render with a visible candidate is marked unscored and contributes no
confirmed regression.

Labels match workload kind, name and namespace, container, port name, before and
after number and effective protocol, and the kind of change. The replay compares
observations one to one, counts extra observations as false positives and missing
labels as false negatives, and includes a deliberate container-label perturbation
that the same matcher rejects.

The local replay has **3 true positives, 0 false positives and 0 false negatives**:
precision is **3 / (3 + 0) = 1.00**, and recall is **3 / (3 + 0) = 1.00**. The
three confirmed observations are two protocol-default regressions and one
number-only change. The clean case adds no observations. One failed-render case
is unscored and excluded from both denominators; it yields no confirmed
regression.

Run with one worker:

```bash
pnpm --filter @ctr/evidence exec vitest run test/named-port-defaults-corpus.test.ts --maxWorkers=1
```

The corpus uses the existing normalized-render comparator. It does not resolve
Services or measure Helm rendering, external datasets, or live cluster behavior.
No quality floor or CI gate is changed.
