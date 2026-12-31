# Stylelint inventory status corpus v1

`fixtures/evaluation/stylelint-inventory-status-corpus-v1/corpus.json` is a
versioned offline replay fixture for `admitStylelintJson`. Run its suite with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/stylelint-inventory-status-corpus.test.ts
```

The fixture holds the warning in `src/a.css` constant while a separately
inventoried `src/b.css` is clean and present, absent, ignored, or has a parse
failure. The complete case mixes an absolute source under the trusted checkout
root with a relative source. It independently labels the exact path, rule,
coordinates and changed-line attribution. The other three reports are
unavailable and must emit no partial diagnostics. A second check rejects an
absolute and relative source pair that normalizes to the same path.

Revision 2 corrects the rule label recorded in revision 1. Complete local scoring uses
one-to-one label matching and yields 1 true positive, 0 extras and 0 misses:
precision 1.0 and recall 1.0. The three unavailable cases are reported
separately and are excluded from both denominators. A deliberately wrong label
yields 0 true positives, 1 extra and 1 miss: precision 0.0 and recall 0.0.
Warning text and parse details are verified absent from admitted results.

These scores measure only this synthetic helper-level corpus. They do not
measure Stylelint model quality or production coverage, and set no quality floor.
External datasets and quality-floor decisions remain open.
