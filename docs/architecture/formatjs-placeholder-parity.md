# FormatJS placeholder parity comparison

`compareFormatJsPlaceholders` is the FormatJS / ICU MessageFormat counterpart to
[`compareLocaleResources`](locale-resource-validation.md). It performs an offline,
deterministic comparison of bounded, already parsed message observations for explicitly
required message IDs. No external parser dependency is used, no I/O is performed, and
caller inputs are never mutated. Outputs return `evidenceLevel: 'static_tool'` and the
fixed `validatorVersion` (`1.0.0`) along with message IDs, source/target locations,
argument names, and formatting kinds—never raw translation bodies. Treat message IDs,
argument names, and file paths as potentially sensitive metadata.

## Input model

The caller supplies:

- `targetLocale`: non-empty locale label for the target inventory.
- `source` and `target`: dense arrays of unique-ID `FormatJsMessageObservation` objects,
  each with `id`, `location` (`file`, 1-based `line`, optional 1-based `column`), and
  `status` (`'parsed'`, `'unavailable'`, or `'unsupported'`).
- `requiredMessageIds`: dense array of required message IDs (deduplicated and sorted
  deterministically using code-unit order).
- `sourceComplete` and `targetComplete`: whether the respective inventory is complete.

Parsed observations carry a bounded recursive `arguments` tree where each node has a
case-sensitive `name` (not Unicode-normalized), a formatting `kind`, and optional
`branches` (`{ selector, arguments }`).

## Supported subset and diagnostics

Supported formatting kinds are:

- `argument` (plain `{name}`)
- `number`
- `date`
- `time`
- `plural` (branching)
- `select` (branching)
- `selectordinal` (branching)

Comparison semantics:

- **Reordering and repetition**: argument order and duplicate occurrences with the same
  name and kind are ignored.
- **Nested branches**: arguments appearing anywhere inside nested `plural`, `select`, or
  `selectordinal` branches are included in the message's `(name -> Set<kind>)` map.
- **Locale-specific plural categories**: branch selectors (such as `one`, `few`, `many`,
  `other`, or `=0`) do not need to match between source and target.
- **Missing and partial inventories**: a missing target ID reports `missing-message` when
  `targetComplete` is true and `unknown-message` otherwise. A missing source ID reports
  `missing-source-message` when `sourceComplete` is true and `unknown-message` otherwise.
- **Unavailable vs unsupported syntax**: `status: 'unavailable'` emits
  `syntax-unavailable`; `status: 'unsupported'`, unrecognized argument kinds, or branches
  attached to non-branching kinds emit `unsupported-syntax`. When either side is
  unavailable or unsupported, argument parity is not guessed.
- **Argument differences**: `missing-argument`, `added-argument`, and
  `argument-kind-changed` (for example `number` vs `date`, or `plural`+`number` vs
  `plural`+`date`) are reported separately in deterministic order.

## Bounds and non-goals

Inputs must be plain objects and dense arrays with no symbols, cycles, or shared object
references. Limits are exported as `FORMATJS_PARITY_LIMITS`: 5,000 messages per
inventory, 5,000 required message IDs, 1,024 characters per message ID/file path/argument
name, 128 characters per locale label, 256 characters per selector/reason, 1,000
arguments per node list, 64 branches per argument, nesting depth 16, 50,000 nodes per
inventory, 5,000 distinct arguments per message, 1,000,000 total characters per
inventory, and 20,000 diagnostics. Exceeding a limit or supplying malformed input throws
rather than emitting a guessed diagnostic.

This helper does not parse raw ICU MessageFormat strings, invoke FormatJS tooling,
make locale policy decisions, enforce CLDR plural-category completeness, generate
translations, assign runtime sandbox provenance, or run browser tests.
