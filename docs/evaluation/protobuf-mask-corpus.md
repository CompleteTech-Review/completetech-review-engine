# Protobuf FieldMask corpus v1

The [synthetic PRs](../../fixtures/evaluation/protobuf-mask-corpus-v1/corpus.json)
pair normalized descriptor revisions with finite masks and hand-written labels.
The [existing helper](../architecture/protobuf-field-mask-paths.md) and its unit
tests already covered path resolution. This replay measures how well
`diffProtobufFieldMaskPaths` identifies the first failure of each newly broken mask.

| PR                         | Expected result                                                                                                               |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `nested-rename`            | Renaming `catalog.v1.Detail.title` to `heading` at tag 7 breaks two masks. The same masks on `archive.v1.Node` still resolve. |
| `repeated-parent`          | Making the recursive `parent` field repeated breaks two traversals. The terminal mask `parent` stays valid.                   |
| `repeated-and-renamed`     | In `parent.parent.title`, only the first `parent` earns credit, even though `title` also disappeared.                         |
| `terminal-and-preexisting` | Repeated `link` and `tags` are valid terminals. Both longer masks were already invalid, even where the failure moved earlier. |
| `repaired-masks`           | Restoring singular traversal and the original field name repairs both tree masks.                                             |
| `updated-masks`            | Supplying the two masks with `heading` makes them resolve against the renamed descriptor.                                     |
| `missing-descriptor`       | The missing `catalog.v1.Detail` descriptor yields one inconclusive notice. The archive descriptor cannot fill the gap.        |

## Local result

From the repository root with Node 24 and dependencies installed, run

```sh
pnpm --filter @ctr/evidence exec vitest run test/protobuf-mask-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

Across 16 paths in six conclusive PRs, the replay measured **5 true positives,
0 false positives and 0 false negatives**. Precision was **5/5 (1.00)** and
recall was **5/5 (1.00)**. The test checks the inconclusive PR separately and
excludes its notice from both denominators.

Each finding consumes one independent label in its own PR. The qualified root,
full mask, qualified parent, zero-based segment index, segment name and reason
must all match. Substituting the second `parent` or the later missing `title`
in the combined case gives zero matches, one extra and one miss. Reversing
descriptor, field and path order leaves the results unchanged.

These measurements cover only the supplied inventories. The replay runs offline
without a protobuf compiler, extraction service or model. It sets no ReleaseGuard
quality floor or regression policy and leaves the companion evaluation repository
unchanged.
