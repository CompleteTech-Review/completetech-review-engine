# ICU rich text sibling grouping

`compareIcuRichTextSiblingGrouping` detects changed argument grouping among repeated
sibling ICU rich text tags that share the same identifier. It complements
`compareIcuRichTextArgumentScope`, which aggregates argument counts by tag path and
therefore treats two separate `<link>` siblings each containing one argument as
equivalent to one `<link>` containing both arguments and an empty sibling.

This is an internal, offline helper with a `static_tool` evidence ceiling. It does
not parse raw ICU text, assess translated text, render HTML, invoke formatters or
external tools, or claim CI evidence.

## Comparison model

The input reuses the existing parsed observation shape from
`icu-rich-text-argument-scope.ts`:

- `messageId`, `location`, `status` (`parsed`, `unavailable`, or `unsupported`),
  and for `parsed` observations a dense `nodes` array of `argument`, `tag`, `plural`,
  `select`, or `selectordinal` nodes.

Within each matching `messageId`, `selectorPath`, and unambiguous `parentTagPath`:

- Direct child tags are grouped by `id`.
- For unique tags (`count === 1`), comparison recurses into the tag's children with
  that tag appended to `parentTagPath`.
- For repeated sibling tags (`count > 1`) containing only direct `argument` nodes,
  each occurrence is reduced to a canonical sorted list of `[argumentName, count]`
  pairs. The sorted multisets of source and target signatures are compared.
- Whole sibling reordering (for example swapping two intact `<link>` tags) and
  reordering arguments inside a single tag produce identical multisets and no
  diagnostics.
- Merges, splits, and redistributions of repeated identical arguments produce a
  `sibling-grouping-mismatch` diagnostic containing only identifiers, paths,
  canonical argument signatures, and locations.

## Inconclusive cases and bounds

The result `status` is `inconclusive` when:

- a message is missing on either side (`missing-message`, `missing-source-message`),
- parse coverage is unavailable or unsupported (`syntax-unavailable`,
  `unsupported-syntax`),
- a selector branch exists on only one side (`unmatched-branch`),
- repeated selector nodes or unmatched selector keys make pairing ambiguous
  (`ambiguous-branch`),
- repeated sibling tags contain nested tags or selectors so parent identity is
  ambiguous (`ambiguous-parent`),
- direct tag counts differ within a scope (`tag-tree-changed`), or
- direct argument counts differ within a scope (`argument-count-changed`).

All inputs must be plain objects with only documented keys (rejecting raw text or
HTML fields), dense arrays, and free of cycles or shared object references. Bounds
reuse `ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS` (derived from
`ICU_RICH_TEXT_PARITY_LIMITS`, including nesting depth and inventory node limits)
via `ICU_RICH_TEXT_SIBLING_GROUPING_LIMITS`. Malformed or oversized inputs throw a
generic error without mutating inputs.

## Evaluation fixture and limits

`fixtures/evaluation/icu-rich-text-sibling-grouping-v1/corpus.json` provides
synthetic seeded, clean, and inconclusive cases with independent labels by
`messageId` and `selectorPath`. The unit test scores local precision and recall on
that fixture and tracks uncertainty separately.

Every result reports `evidenceLevel: 'static_tool'`. This internal module is not
added to package exports, live execution, or policy. It does not prove caller
parses are authoritative, evaluate translation quality, render HTML, or close
external `completetech-review-evals` evaluation floors.
