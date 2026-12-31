# LocaleGuard ICU select literal reachability corpus v1

The [local fixture](../../fixtures/evaluation/select-literal-reachability-corpus-v1/corpus.json)
contains ten fictional shipping messages and revisions for
[compareIcuSelectUnreachableLiterals](../architecture/icu-select-unreachable-literals.md).
Each case supplies parsed source and French target trees, domain declarations,
an expected status and independently authored literal labels.

## Replay

Run the focused test from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/select-literal-reachability-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

## What the cases distinguish

- A translated `priorty` branch is unreachable. The valid `priority` value also
  loses its explicit source branch in translation and falls through to `other`.
  These are two findings for one spelling error.
- A target with only `other` loses a translation when the source
  specializes `priority` and is clean when the source also uses only `other`.
- Holding both trees fixed, expanding the closed domain makes the translated
  `pickup` option reachable. Newly admitted `courier` uses `other` on both sides.
- The nested typo occurs at `["items", "one", "delivery", "priority", "window"]`.
  The outer plural contributes path segments only. In the sibling case,
  `["channel", "email", "delivery"]` loses `priority` while
  `["channel", "sms", "delivery"]` retains it.

## Measured results

Seven checked cases include five seeded defects and two clean controls. The
test matches each observation once within its case by code, message ID, exact
selector path, argument and literal. Precision divides matches by observations.
Recall divides matches by expected labels.

| Diagnostic                       | True positives | False positives | Misses | Precision | Recall |
| -------------------------------- | -------------: | --------------: | -----: | --------: | -----: |
| `unreachable-select-branch`      |              3 |               0 |      0 |       1.0 |    1.0 |
| `literal-falls-through-to-other` |              4 |               0 |      0 |       1.0 |    1.0 |
| Total                            |              7 |               0 |      0 |       1.0 |    1.0 |

Three repeats of the typo with missing, open or ambiguous domains return
`inconclusive`. The test checks each `unavailable-domain` reason and path
separately and excludes these cases from both scores and the clean count.

Deliberately mislabelling `priorty` as `priority` in the typo pair gives one
match, one false positive and one miss, for precision and recall of 0.5 each.
Moving the sibling label to `sms` gives zero matches, one false positive and
one miss. A duplicate report counts as an extra and a duplicate label as a miss.

These synthetic scores cover only the offline comparator on ordinary ICU
`select` nodes. External corpus replay, whole-agent evaluation, the owner's
quality floor and regression gates remain separate work.
