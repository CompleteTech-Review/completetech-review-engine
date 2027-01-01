# LocaleGuard ICU selector corpus v1

`fixtures/evaluation/icu-selector-corpus-v1/corpus.json` is a small fictional
regression corpus for `checkIcuPluralSelectors`. Its versioned synthetic table
defines cardinal and ordinal category sets directly; the test does not fetch
CLDR data or infer categories from a locale name. Every input is a bounded,
already parsed FormatJS observation with a message ID and source location.

The corpus covers cardinal and ordinal rules with different allowed categories,
nested `select`/plural observations, an exact numeric branch, a corrected
translation, an unavailable target locale, unavailable message syntax, and
unsupported message syntax. Expected diagnostics are literal corpus labels,
independent of validator output. Selector diagnostics match one to one across
all reported fields, including message ID, argument, plural kind, selector,
path, and source location. The test requires the exact case ID set and proves
that changing a label or repeating an observation is scored as a mismatch.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/icu-selector-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test prints precision and recall for supported selector findings separately
from unavailable and unsupported diagnostics. Cases with unavailable locale data
or unavailable message syntax are counted separately; they are not treated as
category mismatches. This synthetic corpus is a regression check of the bounded
static helper, not a quality estimate for real translations, CLDR behavior,
FormatJS parsing, the LocaleGuard agent, or live reviews. It sets no quality
floor or CI policy and does not change companion evaluation data.
