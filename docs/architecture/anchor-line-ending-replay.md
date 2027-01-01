# Anchor line ending replay

`packages/review/test/anchor-line-ending-replay.test.ts` covers offline line
anchoring when a same-path TypeScript change converts line endings while moving
code. It uses the real `MockModelGateway` and `runMockReviewWithReconciliation`
entrypoints with small supplied snapshots and generates every prior
`ctr-finding/v2` fingerprint directly from the original bytes.

## Covered cases

- **Line-ending parity on original bytes:** `MockModelGateway` produces the
  same `ctr-finding/v2` fingerprint (`typescript-5.9.3/ast-v1`) from identical
  CRLF and LF snapshots.
- **Line-ending conversions with leading content:** Moving the supported
  `security/no-eval` call across CRLF → LF, LF → CRLF, and CRLF → mixed
  (alternating CRLF and LF) snapshots with blank lines, single-line and block
  comments, non-ASCII text (`café`, `日本語`, `🚀`), and a distinct earlier
  `eval` call resolves both the earlier call (line 8) and the moved target
  (line 13) to their exact hand-counted one-based lines.
- **Observed absence and reintroduction:** Removing the target call while
  retaining the distinct earlier call yields `resolved_in_observed_scope` under
  caller-asserted `open` history and `unchanged` (`reason: 'absent'`) under
  `resolved` history. Reintroducing the target call after moving it under
  explicitly `resolved` history yields `regressed` at the hand-counted line.
- **Ambiguous duplicate control:** Duplicating the identical target call in the
  same scope causes `runMockReviewWithReconciliation` to fail closed by
  rejecting with `FingerprintAnchorError: UNANCHORABLE`.
- **Incremental workflow fixture:** Passing observations through
  `runIncrementalWorkflowSmoke` against the pinned
  `docs/examples/workflow-incremental-v1.json` fixture runs only the
  overlapping `security` specialist, skips the closed finding, checks both open
  finding IDs bound to the new head SHA, and prevents graph `finish` when the
  ambiguous duplicate control rejects.

## Scope and boundaries

This test exercises supplied offline snapshots and caller-asserted history only.
It leaves fingerprint versions (`ctr-finding/v2`, `typescript-5.9.3/ast-v1`),
history ownership, review decisions, and publishing behavior unchanged. It does
not authenticate Git snapshots or ancestry, choose a durable history source,
cover other rules or languages, or establish live production behavior.
