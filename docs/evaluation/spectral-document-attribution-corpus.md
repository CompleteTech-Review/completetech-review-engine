# Spectral document attribution corpus v1

The versioned synthetic fixture in
`fixtures/evaluation/spectral-document-attribution-corpus-v1/corpus.json` replays
`admitSpectralJsonObservations` with two reviewed documents that share a rule and
logical property path, including a numeric property segment. Their source values
use relative and trusted-checkout absolute forms and point to different changed
lines. Independent labels check source attribution, one-based output range
conversion, exact property segments, and the tier 0 static tool evidence ceiling.
The input also carries payload text that must not appear in the admitted result.

From the repository root with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/spectral-document-attribution-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The available local observations score 2 true positives, 0 extras and 0 misses:
precision 1.00 and recall 1.00. The corrected revision is clean. The unreviewed
document is omitted and the invalid range is rejected; these two cases are
reported separately as unavailable to diagnostic scoring. A deliberately wrong
document label leaves one true positive and produces one extra and one miss.
Expected labels are matched one to one, so duplicate output cannot reuse a label.

These measurements apply only to the normalized synthetic observations in this
fixture. They do not measure Spectral execution, source extraction, API quality,
or specialist performance, and establish no external dataset result, quality
floor, or regression gate. Production behavior, external datasets and quality
floors are unchanged.
