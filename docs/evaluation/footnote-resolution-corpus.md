# Footnote resolution corpus v1

`fixtures/evaluation/footnote-resolution-corpus-v1/corpus.json` contains
self-contained fictional extracted snapshots for
`compareMarkdownFootnoteReferences`. Cases cover reordered definitions, separate
uses of one label, document-scoped resolution, duplicate definitions, repaired
references, moved source lines and incomplete extraction. No Markdown is rendered
and no URL is visited.

Expected findings are independently labeled by occurrence ID, diagnostic code,
resolution reason, document path and head line. The replay matches complete
labels one to one, reverses uses and definitions in both snapshots to check exact
attribution under permutation, and perturbs an occurrence label to verify that a
wrong attribution is rejected. Incomplete extraction findings are reported apart
from definite regression metrics.

The definite cases contain 4 labeled regressions: precision is 1 (4/4) and recall
is 1 (4/4). The incomplete case contains 2 separately reported
`incomplete-inventory` findings and is excluded from those scores. These results
measure only this synthetic corpus and the comparison over caller-extracted
snapshots. They do not evaluate Markdown extraction, renderer normalization,
real repositories or review outcomes. No quality floor is set.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/footnote-resolution-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```
