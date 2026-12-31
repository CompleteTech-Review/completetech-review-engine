# ICU CLDR upgrade plural branch coverage

`assessIcuCldrUpgradeCoverage` extends LocaleGuard beyond
[`checkIcuPluralSelectors`](icu-plural-selectors.md) by assessing how plural and
`selectordinal` branch coverage changes when pinned CLDR data moves between two
explicit versions for the same locale while parsed FormatJS translations remain
unchanged. It runs offline with no downloads, no host-locale lookup, no ICU
string parser, and no external dependencies. Outputs carry
`evidenceLevel: 'static_tool'`, `validatorVersion` (`1.0.0`), the caller-supplied
`previousCldrVersion` and `nextCldrVersion` when present, `addedCategories`, and
located diagnostics without raw translation text.

## Input model

The caller supplies:

- `targetLocale`: non-empty target locale identifier.
- `target`: dense array of unique-ID `FormatJsMessageObservation` objects.
- `previousCldrData` (optional): baseline `CldrPluralData` table.
- `nextCldrData` (optional): upgraded `CldrPluralData` table.

No fallback to base language tags, default locales, or the host locale is
performed. Looking up `targetLocale` uses exact key matching on own properties
of each table's `locales` object. The same `CldrPluralData` object reference may
be passed for both `previousCldrData` and `nextCldrData` to verify an unchanged
baseline.

## Comparison rules

When both `previousCldrData` and `nextCldrData` supply category sets for
`targetLocale`:

- Compute newly applicable `cardinal` and `ordinal` categories as the set
  difference `next \ previous`, emitted in canonical CLDR order
  (`zero`, `one`, `two`, `few`, `many`, `other`). Category order within either
  input array is ignored.
- For each parsed observation (sorted deterministically by `messageId`):
  - **`plural` and `selectordinal`**:
    - Check newly applicable `cardinal` categories for `plural` and `ordinal`
      categories for `selectordinal`.
    - Emit `newly-applicable-category-fallback` with `messageId`, `location`,
      `argument`, `argumentKind`, `category`, full selector `path`, and
      `reason` (`'relies-on-other'` when an `other` branch is present, or
      `'missing-other-branch'` when absent) for each newly applicable category
      that does not already have an explicit matching category branch.
    - Exact numeric selectors (such as `=0`, `=1`, `=0.5`) do not satisfy a
      whole CLDR category.
    - Falling back to `other` is reported as a coverage finding, not a syntax
      failure; `status` remains `'checked'`.
    - Emit `missing-other-branch` when no `other` branch exists.
    - Recurse into branch arguments so nested `plural` and `selectordinal`
      nodes are checked with their full selector `path`.
  - **`select`**:
    - Ordinary `select` branch labels are not subject to plural rules.
    - Nested arguments inside `select` branches are still walked so nested
      `plural` and `selectordinal` nodes are assessed with their full `path`.

## Inconclusive outcomes

- When `previousCldrData` or `nextCldrData` is omitted or does not contain
  `targetLocale`, `missing-locale-data` is emitted, `status` is `'inconclusive'`,
  `addedCategories` is empty, and category-difference checks are skipped.
- When an observation has `status: 'unavailable'`, `syntax-unavailable` is
  emitted and `status` is `'inconclusive'`.
- When an observation has `status: 'unsupported'`, an unsupported argument kind,
  unexpected branches on a non-branching kind, or a `plural`/`selectordinal`
  node without `branches`, `unsupported-syntax` is emitted and `status` is
  `'inconclusive'`.

## Bounds and offline limits

Inputs must be plain objects and dense arrays with no symbols, cycles, or shared
object references within each structure, and caller inputs are never mutated.
Limits are exported as `ICU_CLDR_UPGRADE_COVERAGE_LIMITS` (reusing
`ICU_PLURAL_SELECTOR_LIMITS`). Exceeding a limit or supplying malformed input
throws rather than emitting a guessed diagnostic.

Offline limits:

- No CLDR data is bundled or downloaded and the host locale is never consulted.
- No raw ICU MessageFormat text is parsed; callers must supply already parsed
  FormatJS observations.
- Categories removed between CLDR versions are not reported as fallbacks.
- Offset handling, runtime plural formatting, translation quality, and browser
  verification are out of scope.
- This helper does not assign runtime sandbox provenance or imply that CI,
  runtime tests, or live localization checks ran.
