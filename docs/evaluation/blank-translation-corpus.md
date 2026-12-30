# Blank translation corpus v1

The fixture `fixtures/evaluation/blank-translation-corpus-v1/corpus.json` contains
four hand-labeled synthetic target evaluations using one shared required key
inventory and source inventory. The cases include empty and whitespace-only target
strings, nonblank translations, an explicitly exempt path, and the nested `title`
leaf under both `common` and `billing`. French is represented by both a defective
and corrected target; German remains defective. The incomplete Spanish target has
one positively detected blank alongside unknown paths from incomplete or unavailable
coverage.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/blank-translation-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The suite calls `detectEmptyLocaleTranslations` once per target. It scores exact
locale, namespace, and path segment sequences one to one, and checks coverage status
separately so `unknown` and `exempt` entries cannot count as blank detections. The
replay measured 4 true positives, 0 false positives, and 0 misses: precision 1.00
(4/4), recall 1.00 (4/4). Changing a label produces 1 true positive, 1 false
positive, and 1 miss (precision 0.50, recall 0.50), demonstrating that drift fails
the exact match.

These measurements cover only the listed synthetic helper inputs. They do not
measure LocaleGuard model behavior, real translation quality, absent keys in
complete resources, fallback policy, or production review quality. This corpus sets
no quality floor or regression gate; the external evaluation dataset and any owner
quality-floor decision remain open.
