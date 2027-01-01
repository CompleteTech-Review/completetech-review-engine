# ICU rich text argument tag ownership corpus v1

[`fixtures/evaluation/argument-tag-ownership-v1/corpus.json`](../../fixtures/evaluation/argument-tag-ownership-v1/corpus.json)
contains five versioned synthetic comparisons for the existing
`compareIcuRichTextArgumentScope` entry point. The cases cover text-only
translation, stable nested markup, a name escaping a link, arguments swapped
under sibling tags, and an argument move confined to one selector branch.
Every positive record identifies the argument, selector branch, enclosing tag
path, observed counts, and source and target coordinates. Expected records are
written in the fixture independently of the evaluator output.

The Vitest replay compares each exact diagnostic array and scores witnesses by
case ID and complete diagnostic identity. Matching consumes one expected record
at a time, so duplicate diagnostics count only when there is a corresponding
duplicate label. A changed tag-path witness is checked as one miss and one
extra. The harness follows the local synthetic replay and altered-label scoring
pattern used by the AccessFirst baseline corpus.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/argument-tag-ownership-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The focused run reports 8 true positives, 0 false positives and 0 misses,
giving precision 1.00 and recall 1.00. The altered-witness control reports 7
true positives, 1 false positive and 1 miss (precision and recall 0.875).

This is a small synthetic evaluation of already parsed observations. It does
not test markup extraction, ICU runtime behavior, translation quality, or
external repositories. No production behavior, external corpus, or owner-set
quality floor is changed; selecting any future floor or CI policy remains an
owner decision.
