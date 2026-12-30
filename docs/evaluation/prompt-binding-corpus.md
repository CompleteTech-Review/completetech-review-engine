# ModelGuard prompt binding corpus v1

`fixtures/evaluation/prompt-binding-corpus-v1/corpus.json` contains six synthetic before/after revisions with declaration and binding metadata only. Hand-authored expected diagnostics cover a newly required unbound variable whose sibling template has the same name bound, a disappeared binding, an optional declaration and corrected mapping, a source file move, a dynamic inventory, and an incomplete snapshot. No prompt body, extraction step, model call, external dataset, or live service is involved.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/prompt-binding-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The four complete, supported cases include two labeled diagnostics and two clean revisions. The test scores template identity, variable, source, and change kind one to one: each dimension has 2 true positives, 0 false positives, and 0 misses; precision is 2 / (2 + 0) = 1 and recall is 2 / (2 + 0) = 1. Changing the template label yields 0 true positives, 1 false positive, and 1 miss. Dynamic and incomplete inventories are checked separately and each returns the fixed inconclusive result. All diagnostics and results retain `model_inferred` evidence; the corpus does not claim static or runtime proof.

This evaluation measures only the bounded offline comparator against synthetic metadata. The file-move case records the current comparator behavior: because declaration identity includes source file and line, moving an otherwise unchanged template emits no binding-change diagnostic. This is not a quality floor or a claim about extraction, model quality, real prompts, or review outcomes. External datasets and quality floors remain unchanged.
