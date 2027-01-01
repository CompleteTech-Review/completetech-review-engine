# ARIA role state contract corpus v1

This versioned local synthetic corpus replays `evaluateAriaRoleStateContracts`
against literal expected diagnostics and a pinned mapping named
`accessfirst-role-state-v1`. It includes a switch missing its required
`aria-checked` state and carrying the prohibited `aria-pressed` attribute, a
valid neighboring button, an incomplete switch inventory that still reports an
observed prohibited attribute, an unknown role, and two elements on one source
line at different columns. Expected labels check role, location, attribute,
diagnostic code and WCAG references.

The replay compares full diagnostic objects and computes exact diagnostic label
precision and recall with one-to-one matching. The local synthetic case has 4
true positives, 0 false positives and 0 misses (precision 1.00, recall 1.00).
A deliberately changed location label produces 3 true positives, 1 false
positive and 1 miss (precision 0.75, recall 0.75). Coverage remains incomplete
for the incomplete inventory and unknown role even though the incomplete
inventory also produces a definite prohibited-attribute diagnostic.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/role-state-contract-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

This is a small synthetic normalized-input evaluation of the supplied mapping.
It does not establish mapping authority, source extraction accuracy, browser
behavior or accessibility conformance. External corpora, thresholds and release
gates remain outside this evaluation.
