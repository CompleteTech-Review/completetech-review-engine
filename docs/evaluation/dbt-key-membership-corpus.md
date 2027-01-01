# dbt incremental key membership corpus v1

`fixtures/evaluation/dbt-key-membership-v1/corpus.json` contains synthetic paired model inventories with independent expected finding labels. The Vitest replay calls `compareDbtIncrementalKeyDrift` directly. It matches by the complete qualified `model.<package>.<name>` identity, so repeated short names in different packages remain separate. Labels include both finding code and qualified model ID; the scorer consumes each expected label at most once.

The cases cover explicit key removal, equal-length membership substitution, composite reordering, scalar-to-singleton-list equivalence, and a table model carrying the same key configuration. A case with unknown inherited configuration also contains a separate definite removal. An expression case confirms the detector emits only a diagnostic and does not expose the expression. Duplicate qualified identities are held in an invalid case and must throw, separately from valid clean cases.

The four independently labeled regressions matched one to one: 4 true positives, 0 false positives and 0 misses. Precision is 4/(4+0) = 1.00 and recall is 4/(4+0) = 1.00 on this synthetic corpus. The three clean, scorable cases produced 0 findings. The unresolved inherited key and expression cases have diagnostics and do not contribute expected findings to the score. The duplicate identity case is a validation error, not a clean scoring case.

Matching follows exact `(code, model_id)` identity. Key membership is interpreted by the implementation: explicit `null` after a known key means removal; changed normalized membership means change; sorted composite lists and scalar/singleton-list forms with the same membership are equivalent. Only retained models known to be incremental on both sides are compared.

These results cover only the supplied synthetic inventories and helper behavior. They do not establish dbt inheritance correctness, parse SQL or Jinja, inspect warehouse data, establish uniqueness, run dbt, or measure reviewer or agent quality. Inherited configuration that cannot be resolved remains diagnostic, and results remain `model_inferred` rather than CI-verified.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/dbt-key-membership-corpus.test.ts --maxWorkers=1 --reporter=verbose
```
