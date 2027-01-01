# DocSmith assembled reference precedence corpus v1

The [local fixture](../../fixtures/evaluation/assembled-reference-precedence-corpus-v1/corpus.json)
replays eight synthetic assemblies through
[`compareMarkdownReferenceDefinitionScope`](../architecture/markdown-reference-definition-scope.md)
1.0.0. Each input supplies normalized uses, definitions and fragment order.
Within each output and label, assembly order decides which fragment wins.
The earliest definition line in that fragment breaks ties.

Run from the repository root with Node 24 and the workspace dependencies installed.

```bash
pnpm --filter @ctr/evidence exec vitest run test/assembled-reference-precedence-corpus.test.ts --maxWorkers=1
```

## Local result

Six complete cases yielded **5 true positives, 0 false positives and 0 false
negatives**. Precision was **1.00** (5 of 5 reported uses) and recall was
**1.00** (5 of 5 expected uses). Two incomplete cases yielded no claims and
are excluded from both counts.

| Case                     | Expected result                                                                                            |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `two-output-swap`        | Two guide uses switch from `common:9` to `guide-links:4`. Both quick reference uses keep `quick-links:12`. |
| `repeated-fragment`      | Both copies of `tip.md` at line 2 switch from support to the FAQ.                                          |
| `removed-use`            | Only the surviving map link switches from the north heading to the south heading.                          |
| `identical-destinations` | The winner changes but the destination stays the same.                                                     |
| `shadowed-swap`          | Two later definitions swap behind the same winner.                                                         |
| `foreign-label-only`     | Definitions in the course cannot supply the missing label in the notes.                                    |
| `missing-before-order`   | Missing original order gives `complete: false`.                                                            |
| `partial-after-order`    | Omitting the footer gives `complete: false` even with both competing definitions present.                  |

The guide and quick reference share `intro` and `common`. Only the guide moves
its local definitions ahead of `common`. A second replay prepends the unrelated
course and notes to both orders and requires identical findings, even though
the course reverses its own definitions of `setup`.

The checker takes one shared inventory. For `removed-use`, the test verifies
that the supplied uses equal the intersection of the recorded before and
after lists. Passing the full before list would also report `deleted-link`.
This checks the caller's handling of deletions.

## Scoring and limits

Each independently written label matches once by case ID, use occurrence ID,
fragment ID, output path, source line, normalized label, both winning definitions
(fragment ID, output path, line and destination) and `static_tool` evidence.
Changing one field in the sole expected map finding costs one miss and one
extra. Repeating one tip observation cannot satisfy the other copy.

These figures measure only the supplied static examples. They establish no
extraction coverage, renderer behavior, target availability or live DocSmith
performance. The external evaluation repository, quality floor and regression
policy are unchanged.
