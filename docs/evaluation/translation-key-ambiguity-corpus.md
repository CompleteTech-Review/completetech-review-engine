# Translation key ambiguity corpus v1

This local synthetic PR corpus evaluates the existing internal `findI18nextKeySeparatorCollisions` entry point against independently written expected diagnostics. It covers a default dot separator, a custom `::` separator, a disabled separator, and an unrelated-key ambiguity control. The default-separator case places the literal and nested spellings in one locale and namespace, then splits those spellings across a second locale and namespace to verify that inventories are scoped independently. Each positive expected record names the exact source path segments for its required lookup; segment arrays preserve boundaries even when a segment itself contains the separator text.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/translation-key-ambiguity-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The focused run scores 2 true positive witnesses, 0 false positives and 0 misses: precision 1.00 and recall 1.00. The test compares complete outputs per case and scores witnesses using the case ID, locale, namespace, required key and exact segment paths. Its negative control changes one expected path witness and checks for one miss and one extra (precision and recall 0.50); the multiset scorer counts each matched witness once, including duplicate occurrences.

This measures exact static output on four small synthetic PRs. It does not validate real translation extraction, i18next runtime behavior across configuration variants, external corpora or production usage. The access-first baseline corpus is an example of the repository's local synthetic corpus and exact-label approach. No owner-set evaluation floor or CI policy is changed; those decisions remain with the project owner.
