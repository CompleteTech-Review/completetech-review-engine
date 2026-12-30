# AccessFirst mapping baseline corpus v1

This local synthetic corpus evaluates `mapAriaRuleEvidence` against independently
written labels for normalized observations and explicit mapping fixtures. The
cases cover seeded ARIA and semantics observations, a clean report, a similar but
unmapped rule name, an exact tool-version mismatch, and multiple criteria assigned
to one rule. Labels include exact rule, source location, mapping status, finding
type and ordered WCAG criteria. Unmatched observations stay visible as `unmapped`
with no finding type or WCAG assignment.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/access-first-baseline-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The focused run produced 4 true positives, 0 false positives, 0 misses, precision
1.00 and recall 1.00. The test requires all five case IDs, compares each complete
diagnostic with its literal label, and changes one location label to verify that
an incorrect label produces an extra and a miss (precision and recall 0.75).

This measures only exact mapping output for this small synthetic normalized
corpus. It does not execute an accessibility linter, evaluate extraction or
provenance authentication, measure accessibility compliance, or establish a
quality floor or regression gate. The companion evaluation repository and owner
decisions on any per-agent floor or CI policy remain open.
