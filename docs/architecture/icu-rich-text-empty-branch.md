# ICU rich text empty branch detection

`compareIcuRichTextEmptyBranches` detects when a retained rich-text tag occurrence
in an ICU `select`, `plural`, or `selectordinal` branch loses all meaningful child
content while the surrounding message still renders text. It is an internal, offline
helper with a `static_tool` evidence ceiling. It does not parse raw ICU text, render
messages, retain translated text, invoke formatters or external tools, claim how an
application renders a tag, or claim CI evidence.

## Supported subset and comparison

Each observation provides a `messageId`, a `location`, a parsing `status`
(`parsed`, `unavailable`, or `unsupported`), and for `parsed` observations a dense
`nodes` array containing:

- `literal`: `{ kind: 'literal', text, location? }` (meaningful when
  `text.trim().length > 0`; whitespace-only text counts as empty)
- `argument`: `{ kind: 'argument', name, location? }` (renderable placeholder)
- `pound`: `{ kind: 'pound', location? }` (renderable numeric placeholder; allowed
  only inside `plural` or `selectordinal` branches)
- `unsupported`: `{ kind: 'unsupported', location? }` (unparsed or unsupported node)
- `tag`: `{ kind: 'tag', id, occurrence, children, location? }` (explicitly matched
  by `(id, occurrence)` within the same branch path)
- `plural` | `select` | `selectordinal`: `{ kind, name, branches, location? }`

Literal content and renderable placeholders are tracked separately in
`IcuRichTextContentSummary` (`hasLiteral`, `hasPlaceholder`, `hasUnsupported`, and
node counts). A tag is flagged as `empty-retained-tag` only when all three
conditions hold:

1. The matched tag occurrence in the source branch is proven populated (has at least
   one meaningful literal or renderable placeholder).
2. The matched tag occurrence in the target branch is proven empty (no meaningful
   literal, no renderable placeholder, and no unsupported node).
3. The surrounding target message still renders proven text (either in sibling nodes
   within the branch or in an enclosing ancestor scope outside the selector).

Diagnostics report only identifiers, branch paths, locations, and content summaries;
raw literal text is never retained.

## Inconclusive cases and bounds

The result `status` is `inconclusive` when any structural or parsing uncertainty is
encountered:

- missing message on either side (`missing-message`, `missing-source-message`),
- unavailable or unsupported observation (`syntax-unavailable`,
  `unsupported-syntax`),
- an unsupported node preventing proof of prior population, target emptiness, or
  surrounding rendered text (`unsupported-node`),
- repeated or unmatched selectors within a scope (`ambiguous-selector`,
  `unmatched-selector`),
- a branch selector present on only one side (`unmatched-branch`), or
- duplicate or unmatched tag occurrences within a branch path
  (`ambiguous-tag-occurrence`, `unmatched-tag-occurrence`).

Proven `empty-retained-tag` findings in unrelated sibling tags or branches are still
emitted when another tag or branch is inconclusive.

All inputs must be plain objects with only documented keys, dense arrays, and free
of cycles or shared object references. Bounds reuse `ICU_RICH_TEXT_PARITY_LIMITS`
via `ICU_RICH_TEXT_EMPTY_BRANCH_LIMITS`, with an additional `maxTextLength` bound of
4,096 characters per literal node. Malformed or oversized inputs throw a generic
error without mutating caller inputs.

## Evidence and limits

Every result reports `evidenceLevel: 'static_tool'`. This internal module is not
added to package exports, live execution, or policy. It does not prove that
caller-supplied parses are authoritative, assert how an application renders an empty
tag, validate CLDR plural semantics, or imply that tests, drills, or CI ran.
