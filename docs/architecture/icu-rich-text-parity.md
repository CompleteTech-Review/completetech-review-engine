# ICU rich text tag parity

`compareIcuRichTextParity` compares named rich text tag occurrences in bounded,
already parsed ICU message observations for required message IDs. It is an internal,
offline helper with a `static_tool` evidence ceiling. It does not parse markup or ICU
message text, invoke message formatters, execute tools, or claim CI evidence.

## Input and comparison

Each observation has a message ID, a source coordinate, and a parsing status. A
`parsed` observation must provide a tag array; an empty array means the message has no
tags. `unavailable` and `unsupported` observations have no tag array and produce
distinct inconclusive diagnostics instead of being treated as empty. Tag nodes have
an identifier and optional children. Optional branch arrays carry exact selectors and
their own tag arrays, representing branches from an upstream parser. Text content is
not part of the input.

Required message IDs are checked in deterministic code-unit order. Sibling order and
translated text do not affect parity. Repeated tag identifiers are counted, and
children are compared under their corresponding parent. Branch contents are compared
only when the exact selector exists on both sides, so locale-specific or otherwise
unmatched branches do not cause guessed tag diagnostics. A wrapper moved to a
different parent produces a missing and an extra tag diagnostic. Diagnostics contain
only fixed codes, message and tag identifiers, tag paths, and validated source
coordinates.

Inputs must be plain objects and dense arrays without cycles or shared object
references. Bounds are exported in `ICU_RICH_TEXT_PARITY_LIMITS`; malformed data or
excessive input throws a generic error. Inputs are not mutated. The helper does not
establish that supplied observations or coordinates are authoritative, validate
plural semantics, or establish translation quality or runtime behavior.

## Evidence and limits

Every result reports `evidenceLevel: 'static_tool'`, an offline evidence ceiling.
This internal module is not added to shared package exports or tool execution, and it
does not imply that tests, drills, live systems, or CI ran.
