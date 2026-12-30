# i18next plural resource coverage

`checkI18nextPluralCoverage` checks completeness of i18next cardinal plural
resource families using explicit base key paths and caller-supplied, versioned
CLDR plural category sets. It runs offline with no downloads, no translation
loader, and no external dependencies. Outputs carry `evidenceLevel: 'static_tool'`,
`validatorVersion` (`1.0.0`), the caller-supplied `cldrVersion` when present,
and located diagnostics without translated content.

## Input model

The caller supplies:

- `file`: non-empty target resource file label.
- `targetLocale`: non-empty target locale identifier.
- `resource`: decoded plain string/object tree (arrays, accessors, symbols,
  cycles, and shared object references are rejected).
- `resourceComplete`: whether `resource` is a complete inventory for the file.
- `pluralFamilies`: array of explicit base key paths (each a non-empty array of
  exact property names, so literal periods remain distinct from nesting).
- `cldrData` (optional): versioned CLDR plural category table reusing
  `CldrPluralData` from [`icu-plural-selectors.ts`](icu-plural-selectors.md),
  mapping each locale to `cardinal` and `ordinal` category arrays (`zero`,
  `one`, `two`, `few`, `many`, `other`). Each category set must be non-empty
  and include `other`.

No fallback to base language tags or default locales is performed. Looking up
`targetLocale` uses exact own-property matching on `cldrData.locales`.

## Validation rules

Only paths explicitly listed in `pluralFamilies` are checked. Ordinary keys
containing underscores are never guessed to be plural messages. Repeated
declarations in `pluralFamilies` are deduplicated, and families are evaluated
in deterministic code-unit order of their canonical JSON path. Categories are
evaluated in canonical CLDR order (`zero`, `one`, `two`, `few`, `many`,
`other`).

For each declared base path `[...parentPath, baseKey]`:

- Each cardinal category required by `cldrData.locales[targetLocale].cardinal`
  maps to the standard underscore suffix variant key `${baseKey}_${category}`
  under `parentPath`.
- The optional `_zero` override (`${baseKey}_zero`) is allowed even when `zero`
  is not required for the target locale. When `zero` is required by the
  locale's CLDR cardinal set, it is enforced like any other required category.
- When a required variant is absent:
  - `resourceComplete: true` emits `missing-plural-variant`.
  - `resourceComplete: false` emits `unknown-plural-variant` and marks
    `status: 'inconclusive'`.
- When a parent path segment resolves to a string instead of an object, or when
  a present required variant (or optional `_zero` override) is an object instead
  of a string leaf, `unsupported-syntax` is emitted and `status` is
  `'inconclusive'`.
- When `cldrData` is omitted or does not contain `targetLocale`,
  `missing-locale-data` is emitted and `status` is `'inconclusive'`.

Diagnostics contain only `code`, `file`, `basePath`, `variantKey`, `category`,
and `reason`; translation bodies are never included.

## Bounds and offline limits

Inputs must be plain objects and dense arrays with no symbols, cycles, or shared
object references, and caller inputs are never mutated. Limits are exported as
`I18NEXT_PLURAL_COVERAGE_LIMITS`. Exceeding a limit or supplying invalid input
throws rather than emitting a guessed diagnostic.

Offline limits:

- No CLDR data is bundled or downloaded; callers must supply versioned category
  sets for the target locale.
- Only cardinal plural families using the standard underscore suffix form
  (`${baseKey}_${category}`) are checked. Ordinal suffixes, context suffixes,
  custom plural separators, and fallback chains are out of scope.
- ICU plural selector validation and interpolation parity remain separate
  helpers (`checkIcuPluralSelectors`, `compareLocaleResources`,
  `compareFormatJsPlaceholders`).
- This helper does not assign runtime sandbox provenance or imply that CI,
  runtime tests, or live localization checks ran.
