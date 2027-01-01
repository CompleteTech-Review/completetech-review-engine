# ICU number skeleton sign display

`compareIcuNumberSignDisplay` compares explicit ICU number skeleton sign display
tokens for retained `number` arguments across normalized source and translated
FormatJS observations. It is an offline static tool with deterministic
diagnostics and the fixed `static_tool` evidence ceiling. It returns message
IDs, argument names, branch paths, normalized skeletons, sign tokens, and
source/target locations; it never returns message bodies or executes message
formatting.

## Why this exists

`compareIcuFormatStyleParity` reports that a number skeleton changed without
explaining when a translated accounting or monetary value drops the visible
distinction between a positive and a negative amount. This helper isolates that
specific transition.

## Supported sign tokens

Only the unambiguous canonical `sign-*` keyword subset is classified:

- Sign-preserving: `sign-auto`, `sign-always`, `sign-except-zero`,
  `sign-accounting`, `sign-accounting-always`, `sign-accounting-except-zero`,
  `sign-negative`, `sign-accounting-negative`.
- Sign-dropping: `sign-never`.

When a valid skeleton omits any sign token, it is classified as implicit
`sign-auto` (`sourceExplicit: false` / `targetExplicit: false`). Token order is
ignored. Unrelated precision, grouping, currency, and other non-sign skeleton
tokens are skipped.

Any other `sign-*` token, option-suffixed sign token, or concise sign
shorthand (`+!`, `+_`, `+?`, `+-`, `()`, `()!`, `()?`, `()-`) is treated as
unsupported and reported as `sign-display-inconclusive`
(`unsupported-sign-token`). Multiple sign tokens in the same skeleton (including
duplicates) are reported as `sign-display-inconclusive`
(`conflicting-sign-tokens`).

## Comparison

Only `number` arguments retained on both sides with the same message ID,
case-sensitive argument name, and full enclosing branch path are compared.
Repeated same-name `number` arguments in the same branch are matched as a
multiset so reordering produces no false positive.

- A transition from any sign-preserving classification to `sign-never` emits
  `sign-display-lost` with exact source and translation locations.
- Changes between two sign-preserving styles, unchanged `sign-never`, and
  reverse changes from `sign-never` back to a sign-preserving style emit no
  diagnostic.
- Unavailable whole-message parsing emits `syntax-unavailable`; unsupported
  syntax emits `unsupported-syntax`. Per-argument unavailable formatting
  metadata emits `format-metadata-unavailable`.
- A named `style` without a skeleton compared against an explicit sign token
  emits `sign-display-inconclusive` (`style-without-skeleton`).

Input validation and bounds reuse `FORMATJS_PARITY_LIMITS` (up to 5,000
messages and required IDs, 50,000 nodes per inventory, 16 nested levels, 1,000
arguments per node, 64 branches per argument, 1,024 characters per ID/path/name,
256 characters per selector/skeleton/style/reason, 1,000,000 characters per
inventory, and 20,000 diagnostics). Malformed or oversized input throws rather
than guessing.

This helper is intentionally internal (not re-exported from the package root).
Sandbox wiring, public exports, and live execution remain out of scope.
