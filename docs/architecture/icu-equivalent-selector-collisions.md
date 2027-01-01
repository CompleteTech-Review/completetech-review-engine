# ICU equivalent numeric selector collisions

`findIcuEquivalentSelectorCollisions` extends LocaleGuard alongside
[`compareIcuExactSelectors`](icu-exact-selector-parity.md) and
[`checkIcuPluralSelectors`](icu-plural-selectors.md) by detecting duplicate
explicit numeric ICU MessageFormat `plural` and `selectordinal` selectors that
are spelled differently within a single parsed argument branch set (for example,
`=1` and `=1.0`, or `=0`, `=0.0`, and `=00.00`). It is an internal helper in
`@ctr/evidence`, runs offline with no downloads, no ICU string parser, and no
external dependencies, and omits raw translation bodies from all outputs.

## Input model

The caller supplies:

- `locale`: non-empty locale identifier.
- `messages`: dense array of unique-ID `FormatJsMessageObservation` objects
  reusing the observation contract from `formatjs-placeholder-parity.ts`.

Inputs must be plain objects and dense arrays with no symbols, cycles, or shared
object references, and caller inputs are never mutated.

## Normalization and collision rules

- **Accepted decimal grammar**: matches the exact selector grammar of
  `icu-exact-selector-parity.ts` (`/^=(\d+)(?:\.(\d+))?$/`). Non-matching
  selectors (such as CLDR categories `zero`, `one`, `other`, negative numbers,
  signs, scientific notation, or incomplete decimals like `=.5` and `=1.`) are
  not normalized as exact numeric selectors.
- **Exact string normalization**: `normalizeExactNumericSelector` trims leading
  zeros from the integer part (keeping `'0'` when all digits are zero) and
  trailing zeros from the fractional part (dropping the decimal point when no
  fractional digits remain). No floating-point conversion is used, so large
  adjacent distinct integers such as `=9007199254740992` and
  `=9007199254740993` remain distinct.
- **Single branch-set scope**: collisions are reported only when two or more
  distinct spellings inside the same `plural` or `selectordinal` argument
  branch set normalize to the same canonical value. Each collision diagnostic
  emits `code: 'equivalent-numeric-selector-collision'`, `messageId`, `locale`,
  `location`, `argument`, `argumentKind`, `canonicalSelector`, sorted
  `selectors`, and `path`.
- **Independent siblings and nesting**: separate sibling `plural` or
  `selectordinal` occurrences (including repeated argument names in the same
  message), `plural` versus `selectordinal` nodes, and nested arguments (even
  inside colliding parent branches) are checked independently.
- **Identical exact spellings**: repeated identical spellings (such as `=1` and
  `=1`) are not reported as equivalent-spelling collisions; exact duplicate
  selector checking remains separate in `checkIcuPluralSelectors`.
- **Incomplete and unsupported observations**: observations with
  `status: 'unavailable'`, `status: 'unsupported'`, unsupported argument kinds,
  unexpected branches on non-branching nodes, or branching nodes missing
  `branches` emit `syntax-unavailable` or `unsupported-syntax` and mark
  `status: 'inconclusive'`.

Diagnostics are sorted deterministically by `messageId`, `path`, `code`,
`argument`, `argumentKind`, `canonicalSelector`, and `reason`.

## Bounds and limitations

Limits are exported as `ICU_EQUIVALENT_SELECTOR_COLLISION_LIMITS`, reusing
`FORMATJS_PARITY_LIMITS`:

- `maxMessagesPerInventory`: 5000
- `maxMessageIdLength`: 1024
- `maxLocaleLength`: 128
- `maxFilePathLength`: 1024
- `maxReasonLength`: 256
- `maxArgumentNameLength`: 1024
- `maxSelectorLength`: 256
- `maxArgumentsPerNode`: 1000
- `maxBranchesPerArgument`: 64
- `maxNestingDepth`: 16
- `maxNodesPerInventory`: 50000
- `maxTotalCharacters`: 1000000
- `maxDiagnostics`: 20000

Exceeding a limit or supplying malformed input throws rather than emitting a
guessed diagnostic.

Limitations and evidence ceiling:

- Outputs carry `evidenceLevel: 'static_tool'` and do not imply that CI,
  runtime sandbox tests, or live localization checks ran.
- No raw ICU MessageFormat text is parsed; callers must supply already parsed
  FormatJS observations.
- CLDR plural category decisions (`zero`, `one`, `two`, `few`, `many`, `other`)
  and runtime message selection are unchanged.
- Scientific notation, signed numbers, offsets, cross-locale parity, and
  identical duplicate selectors are out of scope.
