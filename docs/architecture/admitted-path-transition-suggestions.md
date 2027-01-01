# Admitted path transition suggestions

This note records offline evidence for `previewAdmittedSuggestions` when admitted captures
describe edited renames and copies (`CTR-E10-F03-T02`, #396).

## Test suite

[admitted-path-transition-suggestions.test.ts](../../apps/worker/test/admitted-path-transition-suggestions.test.ts)
drives `previewAdmittedSuggestions` through both `AdmittedCaptureReader.read` calls using
synthetic versioned (`schemaVersion: 1`) canonical JSON documents with matching SHA-256
`contentHash` values, Git blob SHA-1 file digests, `previousFilename`, extended diff
headers (`similarity index`, `rename from`/`rename to`, `copy from`/`copy to`, `index`),
and distinct old and new paths.

## Verified properties

- **Edited rename destination suggestion:** An edited rename (`src/legacy-total.js` to
  `src/current-total.js`) renders a multi-line right-side suggestion (`start_line: 2`,
  `start_side: 'RIGHT'`, `line: 3`, `side: 'RIGHT'`) with `review.commit_id` set to the
  reviewed head SHA, the exact destination path, and `writes: []`.
- **Edited copy with surviving source:** When `src/shared-calc.js` remains `unchanged`
  and both it and the edited copy `src/copied-calc.js` contain the candidate text, the
  suggestion targets only `src/copied-calc.js` with `writes: []` and no comment on the
  source path.
- **Altered diff headers fail closed:** Independently altering the `diff --git`,
  `rename from`, `rename to`, `---`, `+++`, or extended header kind (`copy from` on a
  renamed entry) leaves findings summary-only with no comments or suggestion markup.
- **Removed destination hunk fails closed:** Removing the destination `@@` hunk from
  either the rename or the copy diff leaves findings summary-only with `writes: []`.
- **Source-only lines receive no suggestion:** Targeting a `LEFT` deletion line on the
  rename produces an ordinary inline comment without a suggestion block. Targeting the
  removed `previousFilename` path stays summary-only.
- **Changed second admission rejects:** Returning a different `previousFilename` and
  `copy from` header on the second `reader.read` causes `previewAdmittedSuggestions` to
  reject without returning a payload.
- **Two-read and no-write invariants:** Every case asserts `reader.read` is called twice
  with `{ tenantId, runId, expectedHeadSha }` and `reader.close` is not called.

## Limits

No production code, filesystem checkout, database, or GitHub write was used. These checks
verify offline dry-run composition against synthetic admitted captures only. Authoritative
reviewed-commit membership, final head rechecks, and live GitHub publication remain open
under [suggestion-boundary.md](suggestion-boundary.md) and #396.
