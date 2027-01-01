# Offline documentation link case mismatches

`findDocLinkCaseMismatches` distinguishes ASCII case-only path mismatches from
genuinely absent relative Markdown destinations. It runs
`validateInternalDocLinks` first, reusing its input validation, percent
decoding, relative path resolution, external link handling, and path length
limits. Only `missing-file` diagnostics are inspected against the complete
caller-supplied repository inventory.

## Supported inputs and behavior

Callers supply the same `files` and `links` arrays accepted by
`validateInternalDocLinks`:

- Exact matches and external destinations (`scheme:` or `//...`) produce no
  diagnostic.
- `invalid-destination`, `missing-anchor`, and `unknown-anchors` diagnostics
  are preserved with their `linkIndex`, `sourcePath`, and `line`.
- Each `missing-file` target is folded using ASCII-only lowercasing (`A`–`Z` to
  `a`–`z`) and matched against the folded repository inventory:
  - Zero matches remain `missing-file` with no suggestion.
  - One unambiguous match becomes `case-mismatch` with `suggestedPath` set to
    the exact tracked repository-relative spelling.
  - Two or more case-colliding matches become `ambiguous-case-match` with no
    `suggestedPath`.
- When a non-empty fragment is present, the decoded fragment is preserved on
  `missing-file`, `ambiguous-case-match`, and `case-mismatch` diagnostics. For
  an unambiguous `case-mismatch`, the fragment is checked against the corrected
  file's `anchors` inventory and reported as `valid`, `missing-anchor`, or
  `unknown-anchors` when anchor data is omitted.

The result preserves `static_tool` as its evidence level and does not mutate
inputs or copy untrusted fields. Invalid inputs fail with the generic error
from `validateInternalDocLinks`.

## Limits

- Only ASCII characters are case-folded; non-ASCII case differences remain
  `missing-file`.
- The helper does not read the filesystem, fetch URLs, parse Markdown, modify
  documentation files, run a sandbox, or authenticate the caller's inventory.
- Package exports, sandbox execution, and publication are unchanged; this module
  remains internal to `@ctr/evidence`.
