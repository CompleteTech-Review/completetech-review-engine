# i18next ordinal resource coverage

`checkI18nextOrdinalCoverage` is an internal offline companion to
[`checkI18nextPluralCoverage`](i18next-plural-coverage.md) for checking
completeness of i18next ordinal plural resource families using explicit base key
paths and caller-supplied, versioned CLDR category sets. It performs no locale
downloads, no runtime translation, and adds no external dependencies. Outputs
carry `evidenceLevel: 'static_tool'`, `validatorVersion` (`1.0.0`), the
caller-supplied `cldrVersion` when present, and located diagnostics without
translated message text.

## Input model

The caller supplies:

- `file`: non-empty target resource file label.
- `targetLocale`: non-empty target locale identifier.
- `resource`: decoded plain string/object tree (arrays, accessors, symbols,
  cycles, and shared object references are rejected).
- `resourceComplete`: whether `resource` is a complete inventory for the file.
- `ordinalFamilies`: array of explicit base key paths (each a non-empty array of
  exact property names, so literal periods remain distinct from nesting).
- `cldrData` (optional): versioned CLDR plural category table reusing
  `CldrPluralData` from [`icu-plural-selectors.ts`](icu-plural-selectors.md),
  mapping each locale to `cardinal` and `ordinal` category arrays (`zero`,
  `one`, `two`, `few`, `many`, `other`). Each category set must be non-empty
  and include `other`.
- `cardinalFallback` (optional, default `false`): whether the caller has
  established that missing ordinal variants may fall back to matching cardinal
  variants (`${baseKey}_${category}`).
- `pluralSeparator` (optional, default `'_'`): the resource key plural
  separator mode. Only `'_'` is supported.

No fallback to base language tags or default locales is performed. Looking up
`targetLocale` uses exact own-property matching on `cldrData.locales`.

## Validation rules

Only paths explicitly listed in `ordinalFamilies` are checked. Ordinary keys
containing underscores are never guessed to be ordinal messages. Repeated
declarations in `ordinalFamilies` are deduplicated, and families are evaluated
in deterministic code-unit order of their canonical JSON path. Categories are
evaluated in canonical CLDR order (`zero`, `one`, `two`, `few`, `many`,
`other`).

- When `pluralSeparator` is any value other than `'_'`, `unsupported-syntax`
  (`unsupported-plural-separator`) is emitted and `status` is `'inconclusive'`.
- When `cldrData` is omitted or does not contain an exact own-property entry for
  `targetLocale`, `missing-locale-data` is emitted and `status` is
  `'inconclusive'`.
- When another entry in `cldrData.locales` matches `targetLocale`
  case-insensitively with a different `ordinal` category set (or a different
  `cardinal` category set when `cardinalFallback` is `true`),
  `conflicting-category-data` (`conflicting-locale-categories`) is emitted and
  `status` is `'inconclusive'`.

For each declared base path `[...parentPath, baseKey]`:

- Each ordinal category required by `cldrData.locales[targetLocale].ordinal`
  maps to the standard ordinal suffix variant key
  `${baseKey}_ordinal_${category}` under `parentPath`.
- The optional `_ordinal_zero` override (`${baseKey}_ordinal_zero`) is allowed
  even when `zero` is not required for the target locale. When `zero` is
  required by the locale's CLDR ordinal set, it is enforced like any other
  required category.
- When a required ordinal variant is absent and `cardinalFallback` is `true`, a
  matching cardinal variant `${baseKey}_${category}` satisfies the requirement
  only if `category` is present in `cldrData.locales[targetLocale].cardinal`.
- When a required variant remains absent:
  - `resourceComplete: true` emits `missing-ordinal-variant`.
  - `resourceComplete: false` emits `unknown-ordinal-variant` and marks
    `status: 'inconclusive'`.
- When a parent path segment resolves to a string instead of an object, or when
  a present ordinal variant (or optional `_ordinal_zero` override, or matched
  cardinal fallback variant) is an object instead of a string leaf,
  `unsupported-syntax` is emitted and `status` is `'inconclusive'`.

Diagnostics contain only `code`, `file`, `basePath`, `variantKey`, `category`,
and `reason`; message text is never included.

## Bounds and offline limits

Inputs must be plain objects and dense arrays with no symbols, cycles, or shared
object references, and caller inputs are never mutated. Limits are exported as
`I18NEXT_ORDINAL_COVERAGE_LIMITS`. Exceeding a limit or supplying invalid input
throws rather than emitting a guessed diagnostic.

Offline limits:

- No CLDR data is bundled or downloaded; callers must supply versioned category
  sets for the target locale.
- Only standard underscore-separated ordinal suffixes
  (`${baseKey}_ordinal_${category}`) and caller-established cardinal fallback
  for supported cardinal categories are checked. Custom separators, context
  suffixes, and locale fallback chains remain out of scope.
- This helper does not assign runtime sandbox provenance or imply that CI,
  runtime tests, or live localization checks ran.
