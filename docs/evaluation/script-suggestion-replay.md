# Script suggestion replay evaluation

This offline replay test ([`script-suggestion-replay.test.ts`](../../packages/review/test/script-suggestion-replay.test.ts)) exercises `renderDryRunPayload` across all script extensions accepted by `renderSuggestion` beyond the existing plain TypeScript and strict JSON suites (`CTR-E10-F03-T02`, #396).

## Exercised extensions

The composer matches script paths with `/\.(?:[cm]?[jt]s|[jt]sx)$/u`. This suite covers:

- `.js` (JavaScript, with final newline)
- `.mjs` (ES module JavaScript, without final newline)
- `.cjs` (CommonJS JavaScript, with final newline)
- `.mts` (ES module TypeScript, without final newline)
- `.cts` (CommonJS TypeScript, with final newline)
- `.jsx` (JSX, with final newline)
- `.tsx` (TSX, without final newline)
- `.ts` (plain TypeScript, as the parser-mode control against `.tsx` and `.jsx`)

Each case composes a real dry-run payload from `runMockReview` with a matching Git blob SHA and a modified-file diff whose prefix lines shift the target range on the `RIGHT` side.

## Covered behaviours

- **Paired valid and broken edits depending on surrounding unchanged lines**: Valid multi-line edits emit fenced suggestions; paired broken edits (missing commas or dangling property colons next to unchanged properties) fail syntax validation and leave the ordinary comment intact without suggestion markup.
- **Mismatched JSX closing element and deletion**: In both `.jsx` and `.tsx`, deleting an inner self-contained element emits an empty suggestion fence that applies cleanly, while deleting an opening `<article>` line leaves a mismatched `</article>` inside `<section>` and is rejected as a plain comment. A `.mts` deletion that removes a closing delimiter (`};`) is likewise rejected.
- **Serialized fence extraction and full-file replay**: Emitted suggestion fences are extracted after `JSON.parse(JSON.stringify(payload))` and spliced back onto the original line ranges (`start_line ?? line` through `line`). Resulting whole files are compared to literal expectations both with and without a final newline.
- **Head and coordinate binding**: Asserts `review.commit_id`, `check.head_sha`, `side: 'RIGHT'`, and `start_side: 'RIGHT'` (for multi-line ranges) with `writes: []`.
- **Stale blob summary fallback**: A snapshot whose blob SHA does not match the file content produces no inline comments and routes the finding to the summary (`{ total: 1, inline: 0, summaryOnly: 1 }`).
- **Parser-mode control**: The same angle-bracket type assertion (`<string>rawValue`) is accepted in `.ts` and rejected in `.tsx` and `.jsx` when TypeScript parses with `jsx: ts.JsxEmit.Preserve`.

## Syntax-only limits

- `renderSuggestion` runs `ts.transpileModule` in memory with `jsx: ts.JsxEmit.Preserve`, `target: ts.ScriptTarget.ESNext`, and `reportDiagnostics: true`. It checks syntax only, not type correctness, lint rules, security properties, or runtime behaviour.
- Replacements are never executed, and this suite does not expand accepted file extensions or change publishing behaviour.
- Publication sanitization runs before syntax screening and rejects replacements that `sanitizePublishedText` would alter (for example, angle-bracket HTML/JSX tags or escaped markdown characters).
- All checks run offline against caller-supplied snapshots (`writes: []`). A matching head label and Git blob SHA do not prove authoritative membership in the reviewed commit; live publication still requires the #403/#972 path and a current-head recheck before writing.
