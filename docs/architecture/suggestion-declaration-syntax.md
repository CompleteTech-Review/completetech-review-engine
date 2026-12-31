# TypeScript declaration suggestion syntax validation

The offline dry-run composer (`renderDryRunPayload` / `composeConsolidatedReview` in
`@ctr/review`) parses TypeScript declaration files (`.d.ts`, `.d.mts`, and `.d.cts`)
without attempting code emission (`CTR-E10-F03-T02`, #396).

## Why

The script suffix check (`/\.(?:[cm]?[jt]s|[jt]sx)$/u`) also matches `.d.ts`, `.d.mts`,
and `.d.cts`. Passing those paths to `ts.transpileModule` fails during emission with
`Debug Failure. Output generation failed` even for valid declarations. Because
`renderSuggestion` catches exceptions and omits suggestion markup, every valid declaration
suggestion previously fell back to an ordinary inline comment.

## How it works

1. The diff position resolver continues to validate repository, pull request, head SHA,
   blob hash, right-side hunk placement, and the full line range.
2. `renderSuggestion` preserves the existing sanitization, control-character, backtick,
   newline, 4096-character size bound, and exact `expected` whole-line checks.
3. For paths matching `/\.d\.[cm]?ts$/u`, the composer builds the prospective complete file
   in memory and parses it with `ts.createSourceFile` using `ts.ScriptTarget.ESNext` and
   `ts.ScriptKind.TS` (matching the repository's existing syntax-only parser usage in
   `packages/review/src/fingerprint-worker.ts` and `packages/review/src/symbol-file-worker.ts`).
4. Only when `parseDiagnostics` is present as an array and contains no
   `ts.DiagnosticCategory.Error` entries does the composer emit a fenced `suggestion`
   block. Missing diagnostics, parse errors, deletions that break surrounding syntax,
   mismatched expected text, oversized replacements, and left-side edits fall back to the
   ordinary inline comment. Stale head snapshots continue to route to the summary.
5. Ordinary JavaScript and TypeScript script extensions continue to use
   `ts.transpileModule`, strict `.json` continues to use `JSON.parse`, `.txt` remains
   accepted without syntax checking, and other extensions remain rejected.

## Offline limits

- This check is syntax-only and runs strictly in memory on the caller-supplied snapshot.
  It does not run a project compiler, load `tsconfig.json` or repository configuration,
  perform type checking, or prove semantic correctness.
- The dry-run payload always returns `writes: []`. No live publishing behavior is changed.
- Live publication still requires an authoritative reviewed-commit snapshot, current head
  recheck, and authorization checks before writing. This offline change does not complete
  #396's end-to-end live acceptance criteria.
