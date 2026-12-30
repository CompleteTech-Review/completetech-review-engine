# Strict JSON suggestion syntax validation

The offline dry-run composer (`renderDryRunPayload` / `composeConsolidatedReview` in
`@ctr/review`) extends `renderSuggestion` to syntax check strict `.json` files
(`CTR-E10-F03-T02`, #396).

## How it works

1. The diff position resolver validates repository, pull request, head SHA, blob hash,
   right-side hunk placement, and the full line range.
2. `renderSuggestion` verifies the candidate's sanitization, control-character, backtick,
   newline, and 4096-character size bounds before matching `expected` against the validated
   whole lines retained from the snapshot.
3. For paths ending in `.json`, the composer builds the prospective complete file in memory
   using the same deletion and multiline line-splicing semantics as TypeScript files and
   validates it with `JSON.parse`.
4. Only syntactically valid strict JSON after application emits a fenced `suggestion`
   block. Any syntax error, trailing comma, broken escape, extra root value, invalid
   surrounding syntax, comment inside `.json`, or mismatched expected text leaves the
   ordinary inline comment intact with no suggestion markup. A stale head snapshot continues
   to route the finding to the summary.

## Existing rules preserved

- JavaScript and TypeScript extensions keep TypeScript's in-memory transpilation syntax
  check.
- Plain `.txt` files keep acceptance without syntax checking.
- Other extensions, including `.jsonc`, remain rejected for suggestion markup.
- Sanitization screening (`sanitizePublishedText`) and the 4096-character replacement limit
  are unchanged.

## Offline boundary

- This validation is strictly offline and in memory. The dry-run payload always returns
  `writes: []`.
- JSONC, JSON Schema validation, repository writes, authoritative commit membership proof,
  and live GitHub publication remain outside scope.
- Live publication still requires an authoritative reviewed-commit snapshot, current head
  recheck, and authorization checks before writing.
