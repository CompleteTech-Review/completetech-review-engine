# ModelGuard prompt cost corpus v1

`model-prompt-cost-corpus-v1` replays `compareModelPromptCosts` using fictional
rate sheets and explicitly supplied token counts. It does not tokenize prompt
text, estimate real prices, call a model, or contact a provider. The evaluator
labels cost increases independently using integer arithmetic over the fixture's
fictional rate numerators and denominators.

The cases cover input growth alongside output reduction, opposite changes that
exactly offset, two model and pricing pins with distinct rates, one logical
prompt progressing through consecutive revision pairs, and an unavailable rate.
Every comparison is checked against its prompt ID and before/after revision pair.
The current helper requires each `promptId` to be unique per call; a repeated ID
across pairs is therefore tested as rejected input. Consecutive pairs for one
logical prompt use distinct pair IDs. Unavailable prices remain diagnostics and
are excluded from positive-label scoring.

## Run locally

From the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/model-prompt-cost-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Scoring and replay result

Positive labels match one to one by `(caseId, promptId, beforeRevision,
afterRevision)`. The fixture has 5 independently demonstrated increases: 5 true
positives, 0 false positives and 0 false negatives, for precision `1.00 (5/5)`
and recall `1.00 (5/5)`. A deliberately wrong prompt label yields 5 true
positives, 1 false positive and 0 false negatives, for precision `5/6` and recall
`5/5`. The exact offset is priced but has zero net numerator and is not labeled
positive. One unavailable-rate observation is reported separately and excluded
from both denominators.

These measurements describe only this small synthetic fixture and local helper
behavior. They do not measure real provider prices, model quality, tokenization,
live execution, or production attribution. Quality floors and CI policy are
unchanged.
