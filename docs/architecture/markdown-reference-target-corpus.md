# Markdown reference target corpus

The versioned local corpus at
`fixtures/evaluation/markdown-reference-target-corpus-v1/corpus.json` replays
`validateMarkdownReferenceTargets` against small synthetic documentation trees.
It covers repeated uses on separate lines, the same label scoped to different
documents, removed files, missing fragments on surviving files, clean relative
links, ambiguous and missing definitions, and incomplete inventories. Each
expected diagnostic pins its use location; target diagnostics also pin their
definition location, which the replay checks as a separate projection.

The corpus labels exact diagnostics one to one, so duplicates cannot be counted
as a single match. A deliberately wrong diagnostic code acts as a negative
control and must produce both false positives and false negatives. No URL is
requested during replay. The result is local `static_tool` evidence over the
provided synthetic inventory; it does not establish extraction completeness or
behavior against external documentation.

Replay from the repository root with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/markdown-reference-target-corpus.test.ts --maxWorkers=1
```

The authored corpus produces 7 exact diagnostic matches, 0 false positives and
0 false negatives (precision 1.0, recall 1.0). The negative control produces 3
true positives, 1 false positive and 1 false negative (precision 0.75, recall
0.75).
