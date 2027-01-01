# PolicyAudit mandatory license corpus v1

The [six synthetic PRs](../../fixtures/evaluation/mandatory-license-corpus-v1/corpus.json)
exercise [compareSpdxMandatoryLicenseDelta](../architecture/spdx-mandatory-license-delta.md)
offline. An atom is mandatory when it appears in every alternative of a component's
expression. Each row supplies both revisions for the same package name and version.

| PR                 | Expected additions                                                                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `move-mit`         | `lark@1.0.0` gains `MIT` in every alternative. Its removal from the mandatory set of `lark@2.0.0` leaves the overall count unchanged.              |
| `bind-exception`   | `reed@1.0.0` gains `GPL-2.0-only WITH Classpath-exception-2.0` and retains `ISC`. The bound pair becomes optional in `reed-tools@1.0.0`.           |
| `two-additions`    | `finch@3.1.0` gains both `Apache-2.0` and `MIT`.                                                                                                   |
| `clean-regrouping` | None. Distributing a conjunction and regrouping alternatives preserve the mandatory sets.                                                          |
| `clean-unchanged`  | None. Repeated alternatives leave only `ISC` mandatory for `cedar`. The bare license and two different exception bindings share no atom for `elm`. |
| `repair`           | None. Starting at the `move-mit` head, a branch without `MIT` returns to `lark@1.0.0`. Version 2 stays unchanged.                                  |

The [test](../../packages/evidence/test/mandatory-license-corpus.test.ts) independently
expands the fully parenthesized fixture expressions. It concatenates alternatives
for `OR` and takes their Cartesian product for `AND`, preserving repeated branches
and treating each `WITH` pair as one atom. These expressions have at most four
alternatives. The test finds atoms common to every alternative on each side,
subtracts the prior set, and checks the resulting labels against the fixture.

Each PR is scored separately. Each reported atom can consume one label with the
exact package name, version and full atom text. Substituting bare `GPL-2.0-only`,
changing the exception or moving the result to another name or version produces
one extra and one miss. A duplicate prediction adds one extra.

## Local replay

Run from the repository root with Node 24 and installed dependencies.

```sh
pnpm --filter @ctr/evidence exec vitest run test/mandatory-license-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay produced **4 true positives, 0 extras and 0 misses**. Precision was
**1.00** (4 of 4 predictions) and recall was **1.00** (4 of 4 labels). Both clean
PRs and the repair returned no additions. Every comparison completed with all
components matched and no inconclusive results.

These figures measure structural agreement on synthetic inputs only. The replay
uses caller-supplied catalogs and runs no scanner, live service or agent. It makes
no legal assessment and sets no release floor or regression gate.
