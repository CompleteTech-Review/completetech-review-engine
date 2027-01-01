# ModelGuard enum null admission corpus v1

The [hand-labeled corpus](../../fixtures/evaluation/enum-null-admission-corpus-v1/corpus.json)
exercises [effective null membership](../architecture/model-output-enum-null-membership.md)
on synthetic pairs of decoded output schemas. A retained property newly admits
JSON `null` only when it previously excluded it and now both constraints allow it.
The type must include `null`, and the enum must be absent or contain JSON `null`.

| Edit      | Seeded example                                                            | Clean control                                                             |
| --------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Enum only | Add JSON `null` to a nullable field's enum or remove its restrictive enum | Add the string `"null"` or let the type keep blocking null                |
| Type only | Widen the type when the enum already includes JSON `null`                 | Widen the type while the enum still excludes null                         |
| Both      | Allow null through both constraints                                       | Swap which constraint blocks null, keep both permissive, or withdraw null |

Other controls cover unchanged schemas and changes in property presence or
optionality. One pair admits null at `["result", "status"]` while withdrawing
it at the literal key `["result.status"]`. Another pair has two admissions among
three siblings.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/enum-null-admission-corpus.test.ts --maxWorkers=1
```

The three tests passed. The scorer matches each finding once by case ID,
direction (`newly-admitted-null`) and exact path segments. Across six seeded and
eight clean pairs, it measured 7 true positives, 0 false positives and 0 false
negatives. Precision and recall were both 7 / 7 = 1.00. The two controls changed the nested label
by substituting the dotted key or reversing the direction. Each yielded 0 matches,
1 false positive and 1 false negative, with precision and recall both 0.

Two more pairs produced only an `inconclusive` diagnostic. An unsupported
`anyOf` sibling invalidates the entire comparison even when another field widens.
An object in the original enum also prevents comparison. Neither pair counts as
clean or contributes to the metrics.

These results measure only `compareModelOutputEnumNullMembership` at
`model_inferred` evidence level. The replay uses no provider or external
evaluation service and sets no agent quality floor or regression policy.
