# AccessFirst ARIA token corpus v1

This synthetic, independently labeled corpus replays `checkAriaValueContracts`
(`1.0.0`) on role-specific `token` and `token-list` fixtures stored in
`packages/evidence/test/fixtures/evaluation/aria-token-corpus-v1/corpus.json`.
Case IDs and labels are versioned under `1.0.0`; make incompatible changes under
a new corpus version.

The ten cases cover:

- `invalid-literal-button-haspopup`: invalid `aria-haspopup="window"` on `button`,
  with distractor mappings for another tool (`other-lint` `5.1.0`) and an older
  version (`a11y-lint` `5.0.0`) to confirm the diagnostic location and WCAG
  association come only from the matching executed tool and version (`a11y-lint`
  `5.1.0`).
- `invalid-member-in-token-list`: one invalid token (`bogus`) among valid members
  (`additions`, `text`) in an `aria-relevant` token list on `status`.
- `token-permitted-on-other-role`: `aria-checked="mixed"` is invalid on `radio`
  and valid on `checkbox`.
- `dynamic-value-inconclusive`: dynamic `aria-expanded` expression stays
  inconclusive with `reason: 'dynamic_value'`.
- `unresolved-role-inconclusive`: `role: null` stays inconclusive with
  `reason: 'unresolved_role'`.
- `unknown-contract-inconclusive`: unsupported attribute/role pair
  (`custom-widget`) stays inconclusive with `reason: 'unknown_contract'`.
- `unmapped-tool-version-mismatch`: executed tool version `5.2.0` has no matching
  mapping (only `5.1.0` exists); the observation stays visible as
  `inconclusive` with `reason: 'missing_wcag_mapping'` and no invented WCAG
  criteria, finding type, mapping status, or `invalidTokens`.
- `unmapped-missing-rule`: empty mapping rules leave the observation visible as
  `inconclusive` with `reason: 'missing_wcag_mapping'` and no invented criteria.
- `inventory-version-mismatch`: mismatched expected `inventoryVersion` stays
  inconclusive with `reason: 'version_mismatch'`.
- `corrected-controls`: corrected `aria-haspopup`, `aria-relevant`,
  `aria-checked`, and `aria-expanded` controls produce `valid` diagnostics with
  mapped Tier 0 `static_tool` WCAG associations.

## Local command

From the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/aria-token-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Scoring and what the replay proves

Observations are matched to independent expected labels one to one as multisets,
so duplicate observations cannot consume the same label twice. Precision is
`TP / (TP + FP)` and recall is `TP / (TP + misses)`, with explicit denominators
reported for each group; an empty denominator yields `null`.

Invalid observations, clean (`valid`) controls, unknown (`inconclusive`) cases,
and rule-mapping coverage are scored separately:

- Invalid observations: 3/3 precision (denominator 3), 3/3 recall (denominator 3).
- Clean (`valid`) controls: 5/5 precision (denominator 5), 5/5 recall (denominator 5).
- Unknown (`inconclusive`) cases: 6/6 precision (denominator 6), 6/6 recall (denominator 6).
- Mapped rule coverage: 8/8 precision (denominator 8), 8/8 recall (denominator 8).
- Unmapped visibility (`missing_wcag_mapping`): 2/2 precision (denominator 2), 2/2 recall (denominator 2).

Perturbing one expected invalid label's WCAG criterion and line produces 2 true
positives, 1 false positive, and 1 miss (`precision = 2/3`, `recall = 2/3`,
denominators 3 and 3). Duplicating one invalid observation produces 3 true
positives, 1 false positive, and 0 misses (`precision = 0.75`, denominator 4;
`recall = 1`, denominator 3). Perturbing a rule-mapping label produces 1 false
positive and 1 miss (`precision = 2/3`, `recall = 2/3`, denominators 3 and 3).

The replay proves only that `checkAriaValueContracts` matches these independent
synthetic labels for role-specific token and token-list checks, preserves exact
locations and matching tool/version WCAG mappings, keeps unmapped findings visible
without invented criteria, separates unknown cases from clean ones, and that the
scorer detects extras, misses, and duplicate observations.

## Scope and limits

This measures local helper behavior only on synthetic normalized inputs. It does
not execute an accessibility linter, parse source files, run a browser, establish
browser accessibility compliance, verify provenance authentication, or evaluate
the full AccessFirst specialist agent. Agent quality floors, CI gates, the
companion evaluation repository, and owner decisions on thresholds remain
unchanged and open.
