# AccessFirst role migration contracts corpus v1

The [seven synthetic cases](../../fixtures/evaluation/role-migration-contracts-corpus-v1/corpus.json)
replay [`evaluateAriaRoleChangeImpact`](../architecture/aria-role-change-impact.md).
The checker already paired retained controls by document, tree scope and element ID
and suppressed existing violations. This replay keeps each control's observed
attributes fixed and uses one caller-supplied mapping, `role-migration-contracts-v1`,
for both snapshots in every case. The button and switch exchange leaves exactly
one `aria-pressed` and one `aria-checked` in each snapshot, so comparing totals
alone would miss all three violations.

| Case                         | Expected outcome                                                                                                                                                | New violations |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------: |
| `exchange-button-switch`     | After the roles trade places, `mute` lacks `aria-checked` and retains a prohibited `aria-pressed`. The new button `alerts` retains a prohibited `aria-checked`. |              3 |
| `compatible-exchange`        | The checkbox and switch both retain `aria-checked` and remain valid under the mapping.                                                                          |              0 |
| `pre-existing-violations`    | A missing state and a prohibited state persist across a role change. A second invalid control stays unchanged.                                                  |              0 |
| `introduced-beside-existing` | The existing `aria-selected` violation stays out of the score while both new violations count.                                                                  |              2 |
| `incomplete-base`            | The partial base inventory prevents claims about newly introduced violations.                                                                                   |              0 |
| `incomplete-head`            | The observed prohibited `aria-pressed` counts. The partial inventory leaves the presence of `aria-checked` unknown.                                             |              1 |
| `independent-roots`          | Three controls share an ID and source location. Both filter roots lack `aria-checked` in separate documents. The summary root is valid.                         |              2 |

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/role-migration-contracts-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay produced **8 true positives, 0 extras and 0 misses**. All eight
observations matched labels (precision **1.00**) and all eight labels matched
observations (recall **1.00**). The replay counts the two incomplete inventories
separately. Only definite violations enter the score.

Each observation consumes one independently written label in its own case.
The match includes document, tree scope, element ID, attribute, violation kind,
both roles, head location, observation code, Tier 0 evidence and the exact ordered
WCAG references from the matching role rule. Moving the catalog label to the
summary root preserves the count of two labels and scores one match, one miss
and one extra. Substituting just the document, ID, attribute, kind or WCAG list
has the same cost.

These results measure static evidence on normalized inputs only. They establish
neither WCAG conformance nor browser behavior. The external
`completetech-review-evals` corpus and regression policy remain unchanged.
An AccessFirst quality floor still requires an owner decision.
