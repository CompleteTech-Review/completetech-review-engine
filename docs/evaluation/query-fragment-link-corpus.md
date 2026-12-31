# Query and fragment internal documentation link corpus

`query-fragment-link-corpus-v1` is a fictional, offline corpus for the existing
`compareInternalDocLinkRegressions` helper. Its nine cases cover a lost nested
page, a removed same-page anchor, a percent-encoded anchor, a literal plus, an
encoded question mark, an unknown anchor inventory, a moved pre-existing
failure, a corrected destination, and an ignored external URL. Query strings
vary between revisions and do not appear in reported diagnostics.

Replay locally from the repository root with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/query-fragment-link-corpus.test.ts --maxWorkers=1
```

The suite requires exact case coverage and compares independently authored
labels one to one by case, status, code, occurrence ID, source path, and head
line. It also reverses both inventories and link lists to verify that occurrence
identity and reported head location do not depend on input order. Four
scorable observations produce 4 true positives, 0 false positives, and 0 false
negatives: precision 1.00 and recall 1.00. One `unknown-anchors` observation
remains unavailable and is measured separately. A deliberately incorrect label
produces one extra observation and one miss.

These measurements apply only to the nine synthetic cases in this fixture.
They do not establish extraction completeness, real repository coverage,
network behavior, live DocSmith execution, trusted provenance, or production
performance. The fixture sets no quality floor or CI policy, and companion
evaluation data remains unchanged.
