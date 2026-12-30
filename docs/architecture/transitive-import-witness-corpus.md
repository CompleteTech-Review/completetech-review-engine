# Transitive import witness corpus

`transitive-import-witness-corpus-v1` is a local synthetic replay for
`compareArchitectureTransitiveImpact`. Its paired complete graphs cover retained
callers newly reaching a maintained target through an intermediary, two equal
shortest diamond routes, a cycle, an existing indirect caller that becomes direct,
a newly added direct edge from a retained caller, a new module excluded from the
population, and an unrelated removed edge. The exact witness is chosen
lexicographically among shortest paths and is asserted with the caller and its
independent `direct` or `indirect` label.

The replay also reverses module and import order and expects identical results.
A dangling import endpoint is tested as invalid input outside the scored cases.
Exact caller, kind, and chain labels are matched one to one; the synthetic scored
population reports precision 1 and recall 1. A deliberately incorrect kind label
produces one false positive and one false negative (precision and recall 7/8).

Run the local replay from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/transitive-import-witness-corpus.test.ts --maxWorkers=1
```

These results cover only the checked-in synthetic graph. They do not set an
ArchGuard evaluation threshold or release gate, and they do not measure external
corpora or live source extraction.
