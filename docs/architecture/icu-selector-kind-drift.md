# ICU selector kind drift

`compareIcuSelectorKindDrift` detects a retained ICU argument whose selector
changes between cardinal `plural` and `selectordinal`. It consumes caller
decoded FormatJS observations, compares selector identities at their enclosing
branch paths, and emits deterministic diagnostics with source and target
locations. Argument and branch ordering do not affect results. Category sets
may differ across locales; category completeness and exact numeric selector
checks remain owned by the plural selector modules.

Repeated identities, repeated branch labels, unsupported argument syntax,
unavailable message syntax, or missing argument metadata make the comparison
inconclusive. Findings contain the argument name, selector kinds, branch path,
locations, and `static_tool` evidence; message text is never included.
Input sizes use `FORMATJS_PARITY_LIMITS` bounds. The focused test command is
`pnpm --filter @ctr/evidence exec vitest run test/icu-selector-kind-drift.test.ts`.

This helper does not parse ICU text, authenticate caller supplied locations or
metadata, establish that inventories are complete, decide whether a locale
should use cardinal or ordinal grammar, verify runtime formatting, or prove
translation quality. `static_tool` is an evidence ceiling for this offline
comparison, not proof that an external tool or live integration ran. It adds no
public export or live integration.
