# ICU measure-unit parity

`packages/evidence/src/icu-measure-unit-parity.ts` provides an internal, offline
comparison of explicit `measure-unit` and `per-measure-unit` tokens in ICU number
skeletons across matching `select`, `plural`, and `selectordinal` branches. It is
not exported from `@ctr/evidence` (`packages/evidence/src/index.ts`).

## Behavior

- Follows LocaleGuard conventions for parsed observations, source locations,
  inventory completeness flags, `FORMATJS_PARITY_LIMITS`, and branch paths
  (`[...path, argumentName, selector]`).
- Emits bounded `static_tool` diagnostics keyed to `messageId` and branch `path`
  without returning complete translations, raw message bodies, or raw skeletons.
- Strips a leading `::` prefix and skips single-quoted literals (including escaped
  `''` pairs) so quoted translated text is not parsed as unit tokens.
- Ignores locale-specific width, precision, grouping, rounding, sign, and notation
  tokens as well as reordered skeleton tokens and translated branch order.
- Matches repeated argument occurrences at the same branch path by exact unit pair
  first, then compares remaining unmatched occurrences deterministically.
- Distinguishes:
  - `denominator-unit-changed`: `per-measure-unit` changed, added, or removed.
  - `unit-removed` / `unit-added`: explicit unit removed or added.
  - `unit-dimension-changed`: unit type prefix (before the first `-`) changed.
  - `measure-unit-changed`: unit changed within the same dimension prefix.
  - `unsupported-compound-skeleton`: duplicate, mixed (`-and-`), double-denominator
    (`-per-` with `per-measure-unit`), orphan `per-measure-unit`, conflicting unit
    stems (`currency`, `percent`, `permille`, `usage`), malformed unit IDs, or
    unterminated quotes.
  - `missing-source-branch`: target contains a branch path absent from source;
    arguments inside that branch are not falsely compared against a missing source.
- Reports `syntax-unavailable`, `unsupported-syntax` (including duplicate branch
  selectors), `format-metadata-unavailable`, `missing-message`,
  `missing-source-message`, and `unknown-message` using the same completeness rules
  as other LocaleGuard parity checks.

## Verification

From the repository root with Node 24 and workspace dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/icu-measure-unit-parity.test.ts --maxWorkers=1
```

## Limits

- Does not convert values, download CLDR data, validate unit membership in a CLDR
  release, or execute MessageFormat templates.
- Does not treat compound units such as `speed-kilometer-per-hour` as equivalent to
  `length-kilometer` + `per-measure-unit/duration-hour`.
- Remains an internal helper until the tool-pack runner and LocaleGuard runtime
  integration are connected.
