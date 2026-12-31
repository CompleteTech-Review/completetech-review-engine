# ARIA value token corpus v1

The seven fictional cases in
`fixtures/evaluation/aria-value-token-corpus-v1/corpus.json` replay
`checkAriaValueContracts` against a pinned role and value inventory. They cover a
token accepted for a button but disallowed for a link, an invalid token inside a
token list, a corrected token literal, a valid list, a dynamic value, an unresolved
role and a contract whose WCAG mapping is unavailable. Expected diagnostic records
are written independently and matched one to one, including status, rule-derived
WCAG attribution where available, and source location.

From the repository root with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/aria-value-token-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The local replay currently labels four conclusive observations: four true positives,
zero extras and zero misses (precision 1.00, recall 1.00). Three observations are
inconclusive: dynamic value, unresolved role and unavailable WCAG mapping. They are
counted separately and never contribute to the clean score. Mutating a seeded
diagnostic's role produces one extra and one miss, proving the exact identity match.

These counts describe only the seven synthetic normalized observations supplied to
this validator. They do not measure source extraction, accessibility compliance or
production quality, and they do not change external evaluations, quality thresholds
or release gates.
