# HPA competing target corpus replay

`hpa-competing-targets-corpus-v1` is a versioned synthetic replay of
`findHpaCompetingTargets`. Its six cases cover a three-HPA competing Deployment
group with a repeated observation, same target names in different namespaces,
different workload kinds, a fixed single target, incomplete inventory coverage,
and a stale inventory head binding. Target namespace and every member HPA's
identity and source locations are labeled in the corpus.

Run the focused replay with:

```bash
pnpm --filter @ctr/review exec vitest run test/hpa-competing-targets-corpus.test.ts --maxWorkers=1
```

The scorer treats each complete conflict group as one observation. Equality
includes target namespace, API version, kind, name, and the full sorted HPA
member and source-location list. Therefore an omitted or extra member, or a
wrong namespace, makes the expected group a miss and the changed group an
extra. The replay has 2 labeled conflict groups and returns 2 exact matches:
2 true positives, 0 false positives, 0 false negatives, precision 1.00, and
recall 1.00. A deliberately altered expectation uses the wrong namespace and
adds a fourth member; the scorer returns 0 true positives, 1 false positive,
and 1 false negative (precision 0.00, recall 0.00).

The stale binding is asserted as a refusal and is excluded from observation
scoring. Clean cases contribute no positive labels. Incomplete inventory still
scores a conflict present in the supplied manifests; the helper reports
`competing-targets` because a concrete conflict takes precedence over incomplete
coverage in its status. This corpus evaluates only these synthetic inputs
and the local helper. It excludes Kubernetes access, deployed-state truth,
manifest extraction quality, live agent behavior, performance, an official
quality floor or regression gate, and all companion repositories.
