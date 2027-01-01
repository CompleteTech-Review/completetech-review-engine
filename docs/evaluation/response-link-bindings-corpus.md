# OpenAPI response link binding corpus

`response-link-bindings-v1` replays synthetic pull request snapshots through
`compareOpenApiResponseLinkParameterLoss`. The OpenAPI documents are local
fixtures; labels in the corpus are authored literally, separately from the
comparator output. This follows the local scoring pattern in the
[AccessFirst baseline corpus](access-first-baseline-corpus.md).

## Focused command

```sh
pnpm --filter @ctr/evidence exec vitest run test/response-link-bindings-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The five cases cover two distinct binding losses on one source operation,
retaining a same-named link on another response status, a removed target
requirement, a newly required target parameter, a changed target, and an
unchanged control. Each diagnostic is matched on its pull request, case,
source operation, response status, link name, target, parameter when present,
and diagnostic kind. The PR and case identifiers are included in score keys, so
a finding assigned to the wrong PR receives no credit.

The focused replay measured 4 true positives, 0 false positives, and 0 false
negatives: precision 1.00 and recall 1.00. Moving one correct finding to a
different PR measured 3 true positives, 1 false positive, and 1 false negative:
precision 0.75 and recall 0.75.

## Limits

This measures only these five synthetic snapshots and the comparator's bounded
static output. It does not measure GitHub extraction, live pull requests,
external evaluation corpora, broader API design quality, or production
performance. Production behavior, external corpora, and owner-set floors remain
unchanged; any floor or regression gate requires an owner decision.
