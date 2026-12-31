# SpecTrace Gherkin doc string bindings

`analyzeGherkinDocStringBindings` is an internal offline helper in
`@ctr/evidence` that extends SpecTrace's `Scenario Outline` example binding
coverage to caller-supplied placeholder locations inside parsed step doc
strings.

It adapts doc string placeholder locations to the existing
`analyzeGherkinExampleBindings` outline binding and requirement trace logic
without modifying package exports, live execution, or policy.

## Supported input subset

The caller supplies bounded, already parsed outline structures bound to a single
repository snapshot:

- `outlines`: each entry contains `path`, `line`, `name`, outline-level
  `references`, parsed `steps`, and `examples` blocks (`line`, optional `name`,
  optional block-local `references`, `headers`, and `rows` with `line` and
  `cells`).
- `steps`: each entry contains `line`, optional step-text `placeholders`
  (`readonly string[]`), and optional `docString`:
  - `status: 'parsed'`: `line` (opening delimiter), optional `endLine` (closing
    delimiter, `>= line`), and `placeholders` (`{ name, line }[]` where each
    `line` falls within `[line, endLine]`).
  - `status: 'unavailable'`: optional `line` and optional `reason`
    (`'missing_placeholders'`, `'unparsed_argument'`, or
    `'parser_unavailable'`).
- `authorizedTargets`: authenticated, authorized `{ kind, identifier, source? }`
  targets (`issue` or `project_requirement`). Extra fields on target objects
  are stripped and never emitted.
- `inventoryComplete`: boolean distinguishing `unreferenced` / `missing`
  (complete inventory) from `unknown` (incomplete inventory).

Raw feature files are not parsed. Step text, doc string body content, and
example cell values are never forwarded downstream or emitted in any output.
Only cell counts are passed to `analyzeGherkinExampleBindings` for ragged-row
checks.

Literal angle brackets (for example `<tag>` or `a < b`) that the caller omits
from `step.placeholders` and `docString.placeholders` are ignored and never
treated as missing bindings.

## Attribution and unavailable input handling

- Repeated placeholder names across a step, multiple doc string lines, or
  multiple steps are deduplicated while preserving sorted `stepLines`,
  `docStringLines`, and `placeholderSources` (`'step'`, `'doc_string'`).
- Each `Examples` block is checked independently; `unboundByBlock` reports
  unbound placeholder names per block with their line and source attribution.
  A header present only in a sibling block satisfies that sibling block and
  does not satisfy blocks where the header is absent.
- If any step in an outline has `docString.status === 'unavailable'`:
  - The helper emits a `doc_string_parse_unavailable` diagnostic for that step.
  - That outline contributes no usable rows or resolved correlation entries.
  - Any target referenced by that outline that is neither `referenced` nor
    `ambiguous` is marked `unavailable`.
  - Top-level `bindingStatus` is `'unavailable'`; otherwise it is `'complete'`.
  - Sibling outlines with complete parse metadata continue to bind normally.

All collections (`outlines`, `steps`, `placeholders`, `examples`, `headers`,
`rows`, `cells`, raw references, and `authorizedTargets`) are bounded by
`LIMIT = 10000`. All arrays and records are sorted deterministically regardless
of input ordering.

## Evidence limits

All outputs remain capped at `model_inferred`. They show only that the supplied
synthetic placeholder and header metadata match structurally; they never imply
that any scenario executed, passed, failed, or was verified in CI.

## Caller responsibilities

1. Parse raw Gherkin feature files and resolve line numbers for outlines, steps,
   doc string delimiters, placeholders, `Examples` blocks, and data rows.
2. Omit literal angle brackets from `placeholders`, and report
   `status: 'unavailable'` whenever doc string placeholder parse information is
   missing or incomplete.
3. Normalize requirement references, authenticate and authorize
   `authorizedTargets`, bind inputs to one snapshot, and set
   `inventoryComplete`.
