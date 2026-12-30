# Locale hardcoded visible text detection

`detectHardcodedVisibleText` adds offline LocaleGuard coverage for hardcoded visible
text alongside [`compareLocaleResources`](locale-resource-validation.md) and
[`compareFormatJsPlaceholders`](formatjs-placeholder-parity.md). It accepts bounded,
caller-extracted literal observations from reviewed UI files and attributes them using
`changed-lines`. No framework parsing, language guessing, automatic translation, or
I/O is performed, and caller inputs are never mutated. Outputs return the fixed
`validatorVersion` (`1.0.0`) and cap evidence at `evidenceLevel: 'static_tool'`.

## Input model

The caller supplies:

- `changedFiles`: pull request diff line ranges indexed with `indexChangedLines`.
- `observations`: dense array of `HardcodedTextObservation` objects, each with:
  - `file`: validated repository-relative POSIX path (no leading `/`, `..`, or unsafe characters).
  - `range`: 1-based inclusive `{ start: { line, column }, end: { line, column } }`.
  - `text`: caller-extracted literal string (used only to skip whitespace-only text and enforce bounds; **never copied** into outputs or errors).
  - `context`: explicit usage classification (`'ui_text'`, `'accessible_label'`, `'user_message'`, `'identifier'`, or `'unknown'`).
  - `localized`: boolean indicating whether the text is supplied through localization.

## Classification and attribution

- Observations with `localized: true`, `context: 'identifier'`, or whitespace-only
  `text` are ignored.
- Attribution intersects `[range.start.line, range.end.line]` with the merged changed
  line ranges for `file`. Unchanged files and non-overlapping spans are skipped.
- Confirmed user-facing literals are emitted in `diagnostics`:
  - `hardcoded-visible-text` for `ui_text` and `user_message`
  - `hardcoded-accessible-label` for `accessible_label`
- Unresolved context (`unknown`) is kept separate in `unresolved` with code
  `unresolved-text-context` so ambiguous strings are never reported as confirmed gaps.
- Duplicate observations with the same file, range, and context are deduplicated, and
  both arrays are sorted deterministically by file, range, code, and context.
- Diagnostics contain only code, file, range, context, and `matchedLines`—never the
  raw literal text. Treat file paths and locations as potentially sensitive metadata.

## Bounds and non-goals

Inputs must be plain objects and dense arrays with no symbols or accessor properties.
Limits are exported as `LOCALE_HARDCODED_TEXT_LIMITS`: 10,000 observations, 1,024
characters per file path, 10,000 characters per text literal, 1,000,000 total text
characters, line/column values up to 1,000,000, and 20,000 combined diagnostics and
unresolved entries. `indexChangedLines` enforces file and changed-line limits.
Exceeding a limit or supplying malformed input throws rather than guessing a result.

This helper does not parse JSX/HTML/templates, infer natural language, translate text,
activate sandboxes, update manifests or UI, or claim live review or CI execution.
