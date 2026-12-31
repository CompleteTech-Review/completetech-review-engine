# ICU rich text argument scope

`compareIcuRichTextArgumentScope` checks whether caller-parsed ICU arguments move
into or out of rich text tags while both the tag tree and total argument counts stay
unchanged. It is an internal, offline helper with a `static_tool` evidence ceiling.
It does not parse raw ICU text, render messages, retain translated text, invoke
formatters or external tools, or claim CI evidence.

## Supported subset and comparison

Each observation provides a `messageId`, a `location`, a parsing `status`
(`parsed`, `unavailable`, or `unsupported`), and for `parsed` observations a dense
`nodes` array containing:

- `argument`: `{ kind: 'argument', name, location? }`
- `tag`: `{ kind: 'tag', id, children?, location? }`
- `plural` | `select` | `selectordinal`: `{ kind, name, branches, location? }`

Sibling reordering inside the same scope is permitted and produces no diagnostics.
For each message and each exactly matched selector branch, if the tag tree and
total argument counts are unchanged, argument counts are compared by enclosing
`tagPath`. Selector names count as arguments at the selector's enclosing tag path;
their branches are compared separately. Repeated arguments are counted within each scope. When a scope count
differs, an `argument-scope-mismatch` diagnostic reports only identifiers, paths,
counts, and locations.

## Inconclusive cases and bounds

The result `status` is `inconclusive` when:

- a message is missing on either side (`missing-message`, `missing-source-message`),
- source or target is unavailable or unsupported (`syntax-unavailable`,
  `unsupported-syntax`),
- a selector branch exists on only one side, such as an unmatched plural category
  (`unmatched-branch`),
- repeated selector nodes or unmatched selector keys make pairing ambiguous
  (`ambiguous-branch`),
- the tag tree structure changed (`tag-tree-changed`), or
- the total argument counts changed (`argument-count-changed`).

All inputs must be plain objects with only the documented keys (rejecting raw text
fields), dense arrays, and free of cycles or shared object references. Bounds reuse
`ICU_RICH_TEXT_PARITY_LIMITS` (including nesting depth and inventory node limits)
via `ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS`. Malformed or oversized inputs throw a
generic error without mutating inputs.

## Evidence and limits

Every result reports `evidenceLevel: 'static_tool'`. This internal module is not
added to package exports, live execution, or policy. It does not prove that
caller-supplied parses are authoritative, validate CLDR plural semantics, or imply
that tests, drills, or CI ran.
