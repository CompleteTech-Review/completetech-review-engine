# Admitted script preview replay

`apps/worker/test/admitted-script-preview-replay.test.ts` exercises the complete offline
path through `previewAdmittedSuggestions` from an admitted capture binding and canonical
document to emitted script suggestion markup (`CTR-E10-F03-T02`, #396).

## What is verified

1. **Filename-dependent parsing on paired `.ts` and `.tsx` captures.**
   Using the same source and replacement, the suite drives paired admissions where the
   admitted filename changes how TypeScript parses the prospective file:
   - An angle-bracket type assertion (`<string>raw`) succeeds in `.ts` and emits a
     suggestion block, but fails in `.tsx` and preserves the ordinary inline comment.
   - A JSX element (`<div />`) succeeds in `.tsx` and emits a suggestion block, but fails
     in `.ts` and preserves the ordinary inline comment.
2. **JavaScript and module extensions.**
   Valid replacements emit suggestion markup and pass independent whole-file parsing for
   `.js`, `.mjs`, `.cjs`, `.jsx`, `.mts`, and `.cts`. TypeScript type annotations are
   rejected under `.js`, `.mjs`, `.cjs`, and `.jsx` while preserving ordinary feedback.
3. **Independent whole-file application and syntax checking.**
   Each emitted suggestion fence and its `RIGHT`-side coordinates are extracted from the
   dry-run payload, spliced back onto the captured source lines by a separate helper, and
   checked with `ts.createSourceFile` parse diagnostics.
4. **Line-boundary and surrounding-syntax cases.**
   The suite covers a multiline deletion (`start_line` to `line` with an empty suggestion
   body), replacing a final line without a trailing newline (without introducing one), and
   a syntactically broken unchanged line elsewhere in the file that rejects the suggestion.
5. **Fail-closed ordinary feedback and changed read rejection.**
   Syntax-invalid replacements, mismatched expected text, and sanitizer-altered
   replacements retain the ordinary inline comment without suggestion markup and with
   `writes: []`. A second admission that changes the filename (`.ts` to `.tsx`) and
   document hash rejects with no preview payload.

## Limits of local evidence

- **Synthetic reader only.** The suite uses an in-memory fake `AdmittedCaptureReader`. It
  does not verify PostgreSQL persistence, Temporal workflows, S3 storage, or live capture
  admission.
- **No authoritative commit membership proof.** Matching head labels and Git blob SHA-1
  hashes inside synthetic documents do not prove that a real commit in GitHub contains those
  bytes.
- **No live GitHub application or head recheck.** All runs return `writes: []`. The suite
  does not prove how GitHub applies suggestion fences, nor does it exercise live head
  revalidation or authorization before writing.
- **Syntax check scope.** `renderSuggestion` screens script files with
  `ts.transpileModule(..., { compilerOptions: { jsx: Preserve, target: ESNext }, reportDiagnostics: true })`,
  which catches syntax and JS-mode type-annotation diagnostics (for example, rejecting
  `: string` in `.js`/`.mjs`/`.cjs`/`.jsx` even when `ts.createSourceFile` alone reports
  no `parseDiagnostics`). It is not full type checking or execution.
- **Sanitizer constraints.** Because `sanitizePublishedText` escapes characters such as
  `<`, `>`, `(`, `)`, `{`, `}`, `[`, and `]`, the paired TS/TSX cases place angle-bracket
  constructs in the surrounding captured source while applying an identical sanitizer-clean
  edit.
- **#396 remains open.** This offline evidence supplements existing JSON and direct
  composer tests; live publication and end-to-end applicability on real pull requests
  remain unverified.
