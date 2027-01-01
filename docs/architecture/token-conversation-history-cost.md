# Offline token conversation history cost

`estimateTokenConversationHistoryCost` estimates how changing which prior turns are retained in
conversation history affects cumulative model input cost across a fixed sequence of turns. It is an
internal offline helper that emits a `token-conversation-history-cost` report with a `static_tool`
evidence ceiling and reuses `estimateTokenCosts` for rate validation, missing-price diagnostics,
and minor-unit arithmetic.

## Inputs and validation

Callers supply:

- `rates`: revision-specific `TokenRate` records validated by `estimateTokenCosts`.
- `turns`: an ordered sequence of at most 1,000 turns, each with a unique `id`, exact `model` and
  `revision`, canonical unsigned decimal `input` and `output` token counts (up to 30 digits), and
  explicit `beforeRetainedTurnIds` and `afterRetainedTurnIds` arrays (each up to 1,000 entries).
- `provenance`: caller-supplied `{ repository, revision }` context, not authentication or a pricing
  source.

Validation rejects sparse arrays, duplicate turn identities, duplicate retained turn identities
within the same side list, self-references, unknown references, forward references (referencing a
turn that has not yet appeared in `turns`), and malformed identifiers or counts with
`invalid normalized input`. Extra unknown properties are ignored and never copied into output, and
caller inputs are not mutated.

## Cost model

Each turn's retained prior turns are evaluated directly from the explicit ID list for that side
(no transitive expansion). For each retained prior turn included in a later request, both its
`input` and generated `output` token counts are added to the later turn's `replayedInputTokens` and
`inputTokens`. Generated `output` tokens for each turn are charged as output once per turn.

Before, after, added, reduced, and delta amounts are computed via `estimateTokenCosts` and exact
reduced fractions (bounded to 512 decimal digits; overflow throws `arithmetic limit exceeded`).
Turns with a missing price for their exact `(model, revision)` are excluded from `turns` and
`currencies` and recorded in `diagnostics` with `code: 'missing-price'` and the affected
`turnIds`, setting `coverage: 'partial'` and `partial: true`. Totals are never aggregated across
currencies.

## Exclusions and boundaries

This helper is a `static_tool` projection over caller-supplied counts and rates. It excludes:

- Tokenization or message formatting overhead.
- Provider defaults or automatic history truncation.
- Prompt caching discounts or cached-token pricing tiers.
- Live rate fetching, currency conversion, or proxy calls.
- Billing, reservation, or ledger changes.

It does not execute a sandbox, modify manifests, or claim that tests, drills, or live pricing
validation ran.
