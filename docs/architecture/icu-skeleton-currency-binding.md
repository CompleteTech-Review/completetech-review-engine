# ICU skeleton currency binding

`checkIcuSkeletonCurrencyBinding` compares explicit currency bindings in
caller-decoded ICU number skeletons against the currency required by each
supplied call site. It is an offline static check with deterministic diagnostics
and the fixed `static_tool` evidence level. It never executes `Intl`, never
infers a currency from `targetLocale`, and never returns message bodies.

## Input assumptions

Callers supply bounded, dense arrays of source and target FormatJS observations
(`parsed`, `unavailable`, or `unsupported`), required message IDs, source and
target completeness flags, and call sites carrying a unique ID, message ID,
case-sensitive argument name, even-length branch path, 1-based source location,
and a currency requirement (`fixed`, `dynamic`, or `unavailable`).

Bounds and source locations reuse `FORMATJS_PARITY_LIMITS` and
`FormatJsSourceLocation` from `formatjs-placeholder-parity.ts`: up to 5,000
messages, required IDs, and call sites; 50,000 nodes per inventory; 16 nested
levels; 1,000 arguments per list; 64 branches per argument; 1,024 characters per
ID, path segment, or name; 256 characters per selector, style, skeleton, or
reason; 1,000,000 characters per inventory; and 20,000 diagnostics.

Malformed inputs (non-plain objects, sparse arrays, duplicate message or call
site IDs, odd-length branch paths, non-3-letter currency codes, shared/cyclic
objects, or oversized values) throw rather than guessing.

## Matching and normalization

Call sites are matched to retained `number` arguments by `(messageId, argument,
normalizedBranchPath)`. Argument names are matched case-sensitively; branch path
selectors have leading/trailing whitespace trimmed and internal whitespace
collapsed. Multiple call sites per message and repeated occurrences of the same
argument at one branch path are preserved and evaluated independently.

Skeletons have an optional leading `::` removed and whitespace collapsed before
tokenization. Token order is ignored, `currency/<code>` tokens are normalized to
uppercase 3-letter ISO-style codes, and `unit-width-*` tokens are recorded as
informational display width only. Changing display width while keeping the same
currency does not report a mismatch.

Source and target observations are each compared independently against the call
site requirement. If both source and translation retain `currency/EUR` while a
call site requires `USD`, both sides report `currency-binding-mismatch`.

## Diagnostic boundaries and `static_tool` limits

- `currency-binding-mismatch`: a confirmed mismatch between a single explicit
  bound currency and a non-contradictory fixed call site requirement.
- `dynamic-currency`: `style: 'currency'` without an explicit `currency/XXX`
  skeleton token, or a call site marked `dynamic`.
- `unsupported-style` / `unsupported-skeleton`: default or non-currency number
  styles, non-currency skeletons, malformed `currency/` tokens, or conflicting
  currency tokens in one skeleton.
- `contradictory-call-site-requirements`: multiple call sites at the same
  `(messageId, argument, path)` require different fixed currencies; confirmed
  mismatch diagnostics are suppressed for that binding key.
- `format-metadata-unavailable`, `call-site-currency-unavailable`,
  `syntax-unavailable`, `unsupported-syntax`, `unknown-message`,
  `missing-message`, `missing-source-message`: incomplete or unsupported
  metadata reported as inconclusive rather than as mismatches.

This module does not parse raw ICU messages, invoke FormatJS or `Intl`, validate
currency codes against CLDR/ISO registries, infer currencies from locales, run
tests in CI, or prove runtime formatting behavior.
