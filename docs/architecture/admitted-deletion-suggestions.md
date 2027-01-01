# Admitted deletion suggestions

This note records offline evidence for the empty replacement branch (`replacement: ''`) of
suggestion rendering exercised through `previewAdmittedSuggestions` (`CTR-E10-F03-T02`,
#396).

## Test suite

[admitted-deletion-suggestions.test.ts](../../apps/worker/test/admitted-deletion-suggestions.test.ts)
drives `previewAdmittedSuggestions` with synthetic `AdmittedCaptureReader` captures whose
documents carry genuine Git blob SHA-1 hashes, SHA-256 content hashes, and matching
unified diffs (including `\ No newline at end of file` markers when the fixture omits a
trailing newline).

## Offline cases covered

- **Single right-side line deletion:** Removes an entire TypeScript line and asserts
  `review.commit_id`, `check.head_sha`, `path`, `line`, `side: 'RIGHT'`, no
  `start_line`/`start_side`, and the exact empty fence `\n\n` + ` ```suggestion\n``` `
  (without an extra blank line inside the fence).
- **Multiline right-side range deletion:** Removes a contiguous `startLine..line` range
  inside a single hunk and verifies `start_line`, `start_side: 'RIGHT'`, `line`,
  `side: 'RIGHT'`, and the exact empty fence.
- **Final line deletion with and without a trailing newline:** Exercises removing the last
  line of a TypeScript file in both trailing-newline modes while verifying the prospective
  file remains valid.
- **Strict JSON deletion validity:** Verifies valid standalone property removal (with and
  without a trailing newline) emits the empty fence, while removing a line that leaves a
  trailing comma or drops the closing brace keeps an ordinary comment without suggestion
  markup.
- **Required delimiter deletion (TypeScript):** Removing a closing `}` fails syntax
  validation and leaves an ordinary positioned inline comment.
- **Stale expected line:** Mismatched `expected` text leaves an ordinary positioned inline
  comment without suggestion markup.
- **Left-side deletion:** A `LEFT`-side finding on a removed `-` diff line keeps its
  ordinary positioned inline comment without suggestion markup.
- **Unprovable range:** A range with `startLine > line` is omitted from `review.comments`
  and routed to `summary-only` findings (`noiseBudget.summaryFindingIds` and the
  `### Summary-only findings` section).
- **Mixed findings and surviving valid edit:** Combines an invalid JSON deletion, a stale
  TypeScript deletion, an unprovable range, and an unrelated valid non-empty edit in one
  admitted capture. Confirms ordinary comments remain inline without suggestion markup,
  the unprovable finding stays summary-only, and the valid unrelated edit retains its
  exact suggestion block.

An independent line-removal helper builds the prospective file contents from each fixture
and checks TypeScript syntax via `ts.transpileModule` diagnostics and strict JSON via
`JSON.parse`.

## Scope and limits

No language support, admission rules, write behavior, or composer logic was changed. Every
run uses an in-memory fake `AdmittedCaptureReader`, asserts `reader.read` runs twice with
no `reader.close`, and returns `writes: []`. Authoritative commit membership, live head
rechecks, and GitHub publication remain open under
[suggestion-boundary.md](suggestion-boundary.md) and #396.
