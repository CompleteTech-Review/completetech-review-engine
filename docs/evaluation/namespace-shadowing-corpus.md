# LocaleGuard namespace shadowing corpus v1

`fixtures/evaluation/namespace-shadowing-corpus-v1/corpus.json` contains seven
synthetic normalized cases for `compareI18nextNestingNamespaceFit`. The cases use
an identical nested key in `common` and `billing` to show a shadowed intended
target, then the corrected lookup order. They also cover complete absence, an
incomplete earlier namespace, a dynamic reference, a key in another locale, and a
literal `checkout.title` segment beside the two-segment `checkout` / `title` path.
The fixture identifies each originating message with `from`; static labels include
the expected target and, for a shadow, the selected namespace.

From the repository root with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/namespace-shadowing-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay matches whole check labels one to one. Inventory row reordering keeps
the result unchanged, while changing the explicit lookup list from
`[common, billing]` to `[partial, common, billing]` changes the check from
`shadowed-target` to `inconclusive`. The separate corrected case looks up only
`billing` and returns `unchanged`. The five conclusive labels produce five true
positives, zero false positives and zero misses (precision 1.00, recall 1.00).
The incomplete earlier namespace and dynamic reference remain two inconclusive
cases and are excluded from those scores. A perturbed selected namespace produces
one false positive and one miss; duplicate actual checks cannot reuse a label.

This is a local score over seven hand-authored synthetic inputs. It does not use a
translation runtime or external locale data, and it does not measure source
extraction, fallback policy, model performance, full LocaleGuard quality or live
reviews. External evaluation repositories and release thresholds remain unchanged;
no evaluation floor or production gate is set by this corpus.
