# DataGuard exclusion constraint identity corpus v1

The [eight fictional revisions](../../fixtures/evaluation/exclusion-constraint-identity-corpus-v1/corpus.json)
pair `east.reservations.no_overlap` and `west.reservations.no_overlap`. Both
combine room equality with range overlap. Each case has hand-written labels
recorded before replay through [the offline comparator](../architecture/migration-exclusion-constraints.md).

| Revision             | Edit                                                                              | Expected report                                                                   |
| -------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| range-v2a            | Replace east range overlap (`pg_catalog.&&`) with equality                        | `exclusion-constraint-changed` with only `elements`                               |
| range-v2b            | Reverse the two west expression/operator pairs                                    | `exclusion-constraint-changed` with only `elements`                               |
| range-v2c            | Change the east effective predicate from active to all rows                       | `exclusion-constraint-changed` with only `predicate`                              |
| range-v2d            | Remove the west constraint and keep east                                          | `exclusion-constraint-removed` for west                                           |
| range-v2e, range-v2f | Reverse inventory order or leave both entries unchanged                           | No diagnostics                                                                    |
| range-v2g, range-v2h | Omit the east predicate after the edit or supply a blank west predicate before it | `exclusion-constraint-inconclusive` with `unknown-predicate` on the affected side |

A seeded change records a difference in the normalized definition. The comparator
cannot infer whether enforcement weakened or strengthened. In particular, the
order of pairs can change while each expression keeps its operator.

## Local replay

From the repository root with Node 24 and dependencies installed, run

```sh
pnpm --filter @ctr/evidence exec vitest run test/exclusion-constraint-identity-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The suite checks exact diagnostics and static tool provenance on all eight cases.
It scores the four seeded and two clean cases together. Each observation consumes
at most one matching label by case, revision pair, schema, table, constraint name,
code, exact change list where applicable, and migration path and line. An extra
report on a clean case counts as a false positive. The two unknown predicates
are checked separately and receive no credit as clean cases.

| Replay                                                    | True positives | False positives | False negatives | Precision | Recall |
| --------------------------------------------------------- | -------------: | --------------: | --------------: | --------: | -----: |
| Original                                                  |              4 |               0 |               0 |      1.00 |   1.00 |
| Swap schemas on the two `elements` reports                |              2 |               2 |               2 |      0.50 |   0.50 |
| Replace the order report with a duplicate operator report |              3 |               1 |               1 |      0.75 |   0.75 |

These results cover only caller-normalized synthetic inventories. No SQL was
parsed or executed, and the source coordinates are fictional. This local replay
does not measure end-to-end DataGuard quality. External evaluations, per-agent
quality floors and regression gates remain unchanged.
