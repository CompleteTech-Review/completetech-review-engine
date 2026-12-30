# Locale target matrix

`assessLocaleTargetMatrix` projects a caller supplied inventory of locale,
direction, tool, and finding combinations over normalized LocaleGuard CI
observations. It calls `assessLocaleGuardEvidence` independently for each
requested combination and returns each assessment with a separate coverage
classification.

Coverage is `verified` when at least one normalized observation exists for the
requested locale, direction, and tool. When none exists, coverage is `missing`
only if the caller marks the inventory complete; otherwise it is `unknown`.
Coverage does not establish reproduction. A target promotes its finding only
when the existing assessor finds a matching reproduced observation with that
finding ID. Evidence is filtered by exact locale, direction, and tool before
assessment, so a passing RTL check or a different target cannot promote another
target's finding. Duplicate references are deduplicated by the existing
assessor. Targets are returned in deterministic locale, direction, tool, and
finding order.

The input is bounded to 200 distinct requested combinations and 1,000 evidence
observations. Scope mismatch rejects the complete assessment. Empty collections
retain the assessor's plain “No CI evidence is available” or “availability is
unknown” wording on target cards; the matrix card and summary report the empty
collection state as well.

This is an offline projection. The caller must authorize installation,
repository, and current head; verify report origin and execution; independently
establish target inventory, finding associations, and completeness; and rebuild
the snapshot when it changes. The helper does not infer locales, launch
Playwright, authenticate reports, or publish customer-facing results. No live
CI or external service is used or demonstrated.
