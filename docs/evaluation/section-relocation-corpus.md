# Section relocation corpus v1

[`fixtures/evaluation/section-relocation-v1/corpus.json`](../../fixtures/evaluation/section-relocation-v1/corpus.json)
contains four versioned synthetic PRs replayed through the private
`validateMarkdownCrossDocumentFragmentMoves` entry point. Literal labels are
stored beside, and separately from, the before/after inventories and links. They
identify stale incoming links, already correct replacements, and suggestions
that remain unresolved. The cases cover a split plus slug change, a compatibility
anchor, a matching old slug in an unrelated document, and unavailable old or
current renderer inventories.

The focused replay command is:

```sh
pnpm --filter @ctr/evidence exec vitest run test/section-relocation-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The corpus produced 5 true positives, 0 false positives, and 0 misses. Precision
is `5 / (5 + 0) = 1.00`; recall is `5 / (5 + 0) = 1.00`. The five scored
diagnostics are two stale-link suggestions and three unresolved suggestions.
Two correctly updated links produce no diagnostic and are counted separately.
The test also moves one correct diagnostic to another PR: it earns no credit for
that PR and is counted as an extra there, while its original PR has a miss.

The access-first baseline corpus is a local example of replaying normalized
fixtures with independent expected labels; this corpus follows that pattern but
scores complete move diagnostics within each PR, including source, old section,
and destination attribution. These results describe only this small synthetic
corpus and the helper's caller-supplied normalized data. They do not establish
real-world precision or recall, authenticate snapshot completeness or section
identity, execute a Markdown renderer, or set an owner-approved floor. External
corpora, production wiring, and owner-set floors remain unchanged.
