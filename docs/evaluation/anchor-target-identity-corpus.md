# DocSmith anchor target identity corpus

`anchor-target-identity-corpus-v1` is a fixed, offline corpus for
`detectDocAnchorRetargeting`. Its seeded duplicate-title revision keeps a
fragment syntactically valid while a new heading takes its suffix anchor. The
corpus also exercises same-page links, relative links with queries and encoded
fragments, a corrected link to the shifted suffix, an independent clean line
shift, and an ambiguous anchor inventory. No web requests or Markdown renderer
changes are involved.

The Vitest test matches independent labels one to one using case ID, status,
link occurrence, source path and line, target path, and both heading identities
and locations. Three confirmed retargets produce 3 true positives, 0 false
positives and 0 false negatives: local precision is 1.00 and local recall is
1.00. The ambiguous inventory is reported separately as one unscored,
inconclusive comparison. A deliberately perturbed heading identity produces
one false positive and one false negative, proving the label comparison detects
the mismatch.

Replay the local corpus with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/anchor-target-identity-corpus.test.ts --maxWorkers=1
```

These measurements describe only this small synthetic corpus. They do not
measure renderer extraction completeness, live DocSmith behavior, or production
performance. The corpus does not set a quality floor or CI policy and does not
modify companion evaluation data.
