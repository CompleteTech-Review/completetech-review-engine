# DocSmith redirect destination corpus

`redirect-destination-corpus-v1` is a synthetic, offline evaluation corpus for
DocSmith's `resolveMarkdownRedirectChains` helper. It uses local route and
anchor inventories stored in
`fixtures/evaluation/redirect-destination-corpus-v1/corpus.json` and performs no
HTTP lookups, builds, or external link checks.

## Local command

```bash
pnpm --filter @ctr/evidence exec vitest run test/redirect-destination-corpus.test.ts --maxWorkers 1
```

## Corpus coverage

The Vitest suite requires all nine stable case IDs and matches independently
authored expected labels one to one by case ID, source path, line number, final
resolution, and diagnostic kind. Final resolutions are traced independently
from each fixture's local route and redirect inventory.

Scored cases (6 failure observations: 6 true positives, 0 false positives, 0
false negatives, precision 1.00, recall 1.00):

- `reachable-redirect-cycle`: a link enters a two-hop redirect cycle returning
  to `docs/legacy-a.md` (`redirect-cycle`).
- `dangling-final-route`: a multi-hop chain ends at a route absent from a
  complete inventory (`dangling-destination`).
- `disappeared-final-fragment`: a chain resolves to a valid page whose final
  fragment is missing from its anchor inventory (`missing-anchor`).
- `two-sources-one-chain`: two links from different source files enter the same
  chain and produce separate failures at each source location
  (`missing-anchor`).
- `redirect-fragment-override`: a redirect target fragment overrides the source
  link fragment, leaving one link valid and one failing (`missing-anchor`).
- `corrected-destination`: a redirect chain resolves to a valid route and
  present fragment with no diagnostics.

Separately asserted categories (1 observation each):

- `conflicting-redirects`: multiple targets for one redirect source
  (`conflicting-redirect`).
- `missing-anchor-metadata`: a resolved target file with no anchor metadata
  (`unknown-anchors`).
- `incomplete-inventory`: an unmapped final route when `complete` is `false`
  (`unresolved-inventory`).

A negative test changes one expected label's final resolution and confirms that
scoring reports one miss (false negative) and one extra (false positive),
dropping precision and recall to 0.00.

## Synthetic scope

These results cover only this small synthetic static corpus. They do not
measure HTTP redirect behavior, documentation builds, external link checks,
extraction completeness, live DocSmith execution, or production performance.
Production code, external datasets, and release thresholds are unchanged.
