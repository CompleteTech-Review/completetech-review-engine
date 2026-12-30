# FormatJS translation provenance corpus v1

This offline corpus exercises retained FormatJS message IDs after their defaults
change. The seeded revision records French and German catalogs at different source
revisions: French `welcome` and German `checkout` are stale. The corrected revision
refreshes French alone, including its `welcome` digest while keeping the visible
French translation unchanged; German `checkout` remains stale. A separate clean
revision checks current provenance, unchanged defaults, and newly added IDs. Missing
and incomplete provenance are diagnosed but excluded from freshness scoring because
their source revision cannot be verified.

Expected diagnostics are literal fixture labels, independently written from the
comparator output. The test consumes labels one to one and compares every diagnostic
field, including locale, message ID and both source digests. It also perturbs a label
to demonstrate a false positive and miss, and verifies serialized diagnostics omit
synthetic message text.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/translation-provenance-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The local stale-provenance replay has precision 1.00 (3 true positives, 0 false
positives) and recall 1.00 (3 true positives, 0 misses); 2 unavailable-provenance
diagnostics are unscored for freshness. These are deterministic results for three
synthetic revisions, not a production quality estimate or a quality floor. No
translation service is used, and no locale resource outside these fixtures changes.
The companion evaluation data, production implementation, quality floors, and CI
gates remain outside this corpus and need their respective owners' decisions.
