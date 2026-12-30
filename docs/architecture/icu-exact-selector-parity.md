# ICU exact selector parity validation

`compareIcuExactSelectors` extends LocaleGuard alongside
[`compareFormatJsPlaceholders`](formatjs-placeholder-parity.md) and
[`checkIcuPluralSelectors`](icu-plural-selectors.md) by comparing explicit
numeric ICU MessageFormat plural and `selectordinal` selectors (such as `=0`,
`=1`, `=0.5`) across parsed source and target FormatJS observations. It is an
internal helper in `@ctr/evidence`, runs offline with no downloads, no ICU
string parser, and no external dependencies, and keeps CLDR category validation
separate. Outputs carry `evidenceLevel: 'static_tool'`, `validatorVersion`
(`1.0.0`), and located diagnostics without raw translation bodies.

## Input model

The caller supplies:

- `targetLocale`: non-empty target locale identifier.
- `source`: dense array of unique-ID `FormatJsMessageObservation` objects.
- `target`: dense array of unique-ID `FormatJsMessageObservation` objects.

Inputs must be plain objects and dense arrays with no symbols, cycles, or shared
object references, and caller inputs are never mutated.

## Comparison rules

Plural and `selectordinal` nodes are keyed by message ID, argument name, and
stable enclosing branch context (`[enclosingArgName, enclosingArgKind,
enclosingSelector]` segments), serialized without separator collisions:

- **Exact numeric selectors**: matched strictly against `/^=\d+(?:\.\d+)?$/`
  using exact string equality (for example, `=0` and `=0.0` are not
  canonicalized). A source exact selector such as `=0` missing from a matching
  target plural emits `missing-exact-selector` even if the target includes a
  CLDR locale category named `zero`.
- **Reordering and additions**: branch order within plural, `selectordinal`, or
  `select` nodes does not affect matching. Additional exact selectors in the
  target that do not appear in the source are allowed without diagnostics.
- **Repeated argument names**: identical argument names in different branch
  contexts (for example, `count` inside `gender=female` vs `gender=male`) are
  compared independently under their full branch paths.
- **Cardinal versus ordinal identity**: `plural` and `selectordinal` are never
  interchangeable. A kind mismatch at the same context emits
  `plural-kind-mismatch`. When a source plural with exact selectors has no
  matching target plural at that context, `missing-matching-plural` is emitted.
- **Ambiguous nesting (inconclusive)**: duplicate `plural`/`selectordinal`
  arguments at the same branch context, or duplicate enclosing branch selectors
  containing nested branching nodes, emit `ambiguous-nesting` and mark the
  result `status: 'inconclusive'`.
- **Absent parse coverage (inconclusive)**: messages missing from source or
  target emit `missing-source-message` or `missing-target-message`. Observations
  with `status: 'unavailable'`, `status: 'unsupported'`, unsupported argument
  kinds, unexpected branches, or branching nodes missing `branches` emit
  `syntax-unavailable` or `unsupported-syntax` and mark `status: 'inconclusive'`.

Diagnostics are sorted deterministically by `messageId`, `path`, `code`, and
`selector`.

## Bounds and offline limits

Limits are exported as `ICU_EXACT_SELECTOR_PARITY_LIMITS`, reusing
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

Offline limits and evidence ceiling:

- This helper emits `evidenceLevel: 'static_tool'` and does not assign runtime
  sandbox provenance or imply that CI, runtime tests, or live localization
  checks ran.
- No raw ICU MessageFormat text is parsed; callers must supply already parsed
  FormatJS observations.
- CLDR plural category checks (`zero`, `one`, `two`, `few`, `many`, `other`)
  remain separate in `checkIcuPluralSelectors`.
- Offset handling, numeric canonicalization (`=0` vs `=0.0`), runtime plural
  formatting, translation quality, and browser verification are out of scope.
