# Sibling anchor reconciliation

`packages/review/test/sibling-anchor-reconciliation.test.ts` verifies offline
line anchoring across a four-revision sequence in one file (`src/siblings.ts`)
containing identical `eval(input);` statements in two differently named
functions (`runPrimary` and `runFallback`).

Because `MockModelGateway` runs `extractAnchors` in mock mode and returns only
the first occurrence per file in source order, the test calls `extractAnchors`
directly with explicit per-site `line` and `column` specifications to observe
both siblings independently. A separate assertion confirms that
`MockModelGateway` continues to emit only the first occurrence per file with
`ctr-finding/v2` and `typescript-5.9.3/ast-v1`.

## Hand-labelled sequence

| Revision | Change                                                  | `runPrimary` line       | `runFallback` line |
| -------- | ------------------------------------------------------- | ----------------------- | ------------------ |
| `r1`     | Initial source order (`runPrimary`, then `runFallback`) | `2`                     | `6`                |
| `r2`     | Reorder both functions                                  | `6`                     | `2`                |
| `r3`     | Remove `eval(input);` from `runPrimary`                 | absent (`UNANCHORABLE`) | `2`                |
| `r4`     | Restore `eval(input);` after unrelated line shifts      | `12`                    | `8`                |

Each present occurrence is checked against fixed `ctr-finding/v2` /
`typescript-5.9.3/ast-v1` anchors and fingerprints:

- `runPrimary`: `fe7b5191b9d2d53222e7f95d0cb3d90d`
- `runFallback`: `0eb2682ac450c288994731e8bd30c111`

## What this verifies

- Neither sibling inherits the other's anchor or fingerprint at any revision.
- `runFallback` preserves its identity across reordering, removal of its
  sibling, and unrelated line shifts.
- Restoring `eval(input);` in `runPrimary` after removal and unrelated line
  shifts recovers its original anchor and fingerprint at line `12`.
- Two identical `eval(input);` statements within one function scope without a
  discriminator fail safely with `FingerprintAnchorError` (`UNANCHORABLE`) and
  a content-free message.

## Scope and limits

This is offline test coverage against supplied file snapshots. It leaves
lifecycle policy, `MockModelGateway` behavior, and fingerprint versions
unchanged, and it does not authenticate Git history, provide durable cross-run
persistence, or establish no-repost delivery. Those remain governed by
[`finding-reconciliation.md`](finding-reconciliation.md) and
[`finding-fingerprints.md`](finding-fingerprints.md).
