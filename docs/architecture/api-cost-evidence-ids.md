# APIShield and CostWise nonblank evidence IDs

Issues #510 and #581. Both `evaluateApiShieldCi` and `evaluateCostWiseCi`
previously validated `id` and `matchedFindingId` with length bounds alone
(`min(1).max(200)`), which allowed whitespace-only finding IDs, evidence IDs,
and non-null match links to pass schema validation and even promote findings.

Both evaluators now require every finding `id`, evidence `id`, and non-null
`matchedFindingId` to contain at least one non-whitespace character
(`z.string().min(1).max(200).regex(/\S/)`), matching the existing nonblank ID
convention used by other CI evidence evaluators in `@ctr/review`.

- Stored values are not trimmed or normalized. Opaque IDs with identical
  padding still match; differently padded IDs remain distinct and do not match.
- Current length bounds (1 to 200 characters) are unchanged.
- `null` remains the explicit unmatched marker for `matchedFindingId`.
- If any record in a snapshot has an invalid ID or match link, snapshot
  parsing rejects the entire snapshot even when other records are valid or
  unlinked.
- Scope/head checks, source/tier/tool/outcome rules, and offline-only
  boundaries are unchanged. Neither evaluator makes network requests, accesses
  billing APIs, or selects producers.

## Open items

- Producer integration, trusted provenance and matching, current-head race
  mitigation (#611), and non-SARIF delivery activation (#612) stay outside
  these offline evaluators.
- Owner decisions on allowed APIShield report fields / runtime promotion
  policy (#510) and CostWise export-only vs. read-only billing API scope
  (#581) remain open.
