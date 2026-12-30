# ICU plural selector validation

`checkIcuPluralSelectors` extends LocaleGuard beyond
[`compareFormatJsPlaceholders`](formatjs-placeholder-parity.md) by checking plural
and `selectordinal` branch selectors on the existing parsed FormatJS message
observations. It runs offline with no downloads, no ICU string parser, and no
external dependencies. Outputs carry `evidenceLevel: 'static_tool'`,
`validatorVersion` (`1.0.0`), the caller-supplied `cldrVersion` when present,
and located diagnostics without raw translation text.

## Input model

The caller supplies:

- `targetLocale`: non-empty target locale identifier.
- `target`: dense array of unique-ID `FormatJsMessageObservation` objects.
- `cldrData` (optional): versioned CLDR plural category table with `version` and
  `locales`, mapping each locale to separate `cardinal` and `ordinal` category
  arrays (`zero`, `one`, `two`, `few`, `many`, `other`). Each category set must be
  non-empty and include `other`.

No fallback to base language tags or default locales is performed. Looking up
`targetLocale` uses exact key matching on own properties of `cldrData.locales`.

## Validation rules

For each parsed observation (sorted deterministically by `messageId`):

- **`plural` and `selectordinal`**:
  - Require an `other` branch (`missing-other-branch` when absent).
  - Flag duplicate selector strings within the same plural argument
    (`duplicate-selector`).
  - Recognize explicit non-negative numeric selectors matching `/^=\d+(?:\.\d+)?$/`
    (such as `=0`, `=1`, `=0.5`) without treating them as CLDR category names.
  - Validate non-numeric selectors against `cardinal` for `plural` and against
    `ordinal` for `selectordinal` (`unsupported-plural-category`).
  - Do not demand every allowed category for the locale; only `other` is required.
- **`select`**:
  - Ordinary `select` branch labels are not subject to plural rules, duplicate
    checks, or the `other` requirement from this checker.
  - Nested arguments inside `select` branches are still walked so nested `plural`
    and `selectordinal` nodes are validated and located with their full `path`.
- **Inconclusive outcomes**:
  - When `cldrData` is omitted or does not contain `targetLocale`,
    `missing-locale-data` is emitted, `status` is `'inconclusive'`, and
    category membership checks are skipped. Structural checks (`missing-other-branch`,
    `duplicate-selector`) still run.
  - When an observation has `status: 'unavailable'`, `syntax-unavailable` is
    emitted and `status` is `'inconclusive'`.
  - When an observation has `status: 'unsupported'`, an unsupported argument kind,
    unexpected branches on a non-branching kind, or a `plural`/`selectordinal`
    node without `branches`, `unsupported-syntax` is emitted and `status` is
    `'inconclusive'`.

## Bounds and offline limits

Inputs must be plain objects and dense arrays with no symbols, cycles, or shared
object references, and caller inputs are never mutated. Limits are exported as
`ICU_PLURAL_SELECTOR_LIMITS` (reusing `FORMATJS_PARITY_LIMITS` plus 64 characters
for `cldrData.version`, 16 categories per set, and 500 locales per table).
Exceeding a limit or supplying malformed input throws rather than emitting a
guessed diagnostic.

Offline limits:

- No CLDR data is bundled or downloaded; callers must supply versioned category
  sets for the target locale.
- No raw ICU MessageFormat text is parsed; callers must supply already parsed
  FormatJS observations.
- Explicit numeric selector comparison is exact string matching (for example,
  `=0` and `=0.0` are not canonicalized).
- Offset handling, runtime plural formatting, translation quality, and browser
  verification are out of scope.
- This helper does not assign runtime sandbox provenance or imply that CI,
  runtime tests, or live localization checks ran.
