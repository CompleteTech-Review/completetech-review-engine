# PlatformScout browser flow intersection corpus

The [v1 fixture](../../fixtures/evaluation/browser-flow-intersection-corpus-v1/corpus.json)
replays [`assessBrowserTargetIntersection`](../architecture/browser-target-intersection.md)
against a pinned synthetic table. The fictional browser `northstar` has two distinct
version strings, `"1"` and `"1.0"`. A flow needs every usage on the same version.
Each fallback needs every prerequisite on that version too.

## Expected outcomes

With the matching revision `synthetic-flow-v1`, the labels below give each status
and its zero-based blocking usage indices. An empty list means no usage blocks the flow.

| Flow                 | `"1"`              | `"1.0"`            | Evidence                                                                               |
| -------------------- | ------------------ | ------------------ | -------------------------------------------------------------------------------------- |
| `split-usages`       | incompatible `[1]` | incompatible `[0]` | Only `"1"` can read and only `"1.0"` can write.                                        |
| `split-fallback`     | incompatible `[0]` | incompatible `[0]` | Neither version supports sharing directly. The bridge needs both read and write.       |
| `alternate-fallback` | incompatible `[1]` | supported `[]`     | Both can open. Only `"1.0"` can both encode and write, completing the second fallback. |
| `missing-row`        | unresolved `[1]`   | supported `[]`     | The preview row exists only for `"1.0"`.                                               |
| `partial-support`    | supported `[]`     | unresolved `[0]`   | Both can encode, but packing has only partial support on `"1.0"`.                      |

The second replay requests `synthetic-flow-v2` with the same v1 table. All ten
outcomes are unresolved. Every usage blocks, including primaries and complete
fallbacks that passed with the matching pin.

## Local scoring

The [Vitest suite](../../packages/evidence/test/browser-flow-intersection-corpus.test.ts)
checks all 20 independently written labels. It matches each prediction at most
once by case, flow, browser, exact version string, status and blocking indices.
The score includes five incompatible and three supported results. The suite
checks the 12 unresolved results separately and excludes them from both denominators.

| Replay           | True positives | False positives | False negatives | Precision (matches / predicted) | Recall (matches / expected) |
| ---------------- | -------------: | --------------: | --------------: | ------------------------------: | --------------------------: |
| Pinned replay    |              8 |               0 |               0 |                      8/8 = 1.00 |                  8/8 = 1.00 |
| Swapped versions |              6 |               2 |               2 |                      6/8 = 0.75 |                  6/8 = 0.75 |

The negative control exchanges the status and blockers of `alternate-fallback`
between the two versions. The totals stay at five incompatible and three supported,
but both predictions now belong to the wrong version. A second control changes
one blocker and duplicates a prediction to test one-to-one matching.

```bash
pnpm --filter @ctr/evidence exec vitest run test/browser-flow-intersection-corpus.test.ts --maxWorkers=1
```

These local `static_tool` results cover only declared inputs. The replay fetches
no data and runs no browsers. It cannot establish real fallback selection,
browser compatibility or live PlatformScout performance. External evaluations,
quality floors and release gates remain unchanged.
