# Theme state order reversal

`compareThemeStateOrderReversal` is an internal `@ctr/evidence` helper that
compares caller-supplied before and after theme inventories for explicit
component state pairs. It uses the same inventory and usage record conventions as
`compareDesignTokenStateDistinction`, and requires each pair to declare an
explicit `expectedOrder` (`'first-lighter'` or `'first-darker'`).

For each theme present and complete in both revisions, aliases are resolved
independently per theme and revision. A diagnostic is emitted only when:

- both before and after tokens resolve to opaque sRGB colors,
- the before revision satisfies the declared relative luminance ordering, and
- the after revision reverses that ordering while the two resolved colors remain
  distinct and have different relative luminance.

Pairs whose states collapse to equal colors or equal relative luminance are
recorded as `inconclusive` (`equal-luminance`). Unchanged pre-existing ordering
violations are not reported as reversals. When both colors move together while
preserving the declared ordering, no diagnostic is emitted.

## Supported color syntax and bounds

Only opaque six-digit `#RRGGBB` and eight-digit `#RRGGBBFF` sRGB hex values are
supported; values are case-normalized. Non-opaque alpha values (such as
`#RRGGBBAA` where `AA` is not `FF`), `rgba(...)`, named colors, missing tokens,
alias cycles, and incomplete themes produce `inconclusive` entries rather than
diagnostics. Unrelated tokens with unsupported colors do not block valid pairs.

Input bounds match `design-token-state-distinction`: at most `500` themes,
`20,000` tokens total, `5,000` pairs, `1,024` characters per label, `1,000,000`
total label characters, and `1,000,000` alias resolution steps. Malformed
records, duplicate themes or tokens, ambiguous tokens (both `alias` and
`color`), duplicate states within a pair, missing/invalid expectations, and
conflicting expectations for the same pair are rejected.

## Determinism and evidence limitations

Pairs are canonicalized by sorting the two state names alphabetically and
flipping `expectedOrder` when swapped, so reordered inputs yield identical
diagnostics and inconclusive entries.

Diagnostics carry a `static_tool` evidence ceiling. Relative luminance ordering
is an offline token comparison only: it does not introduce brand or contrast
thresholds, does not evaluate rendered compositing or transparency, and does not
claim a WCAG failure or any runtime/visual test result. Callers supply and
authenticate the theme inventories, component state pairs, and declared ordering
expectations.
