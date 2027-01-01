# ESLint CleanCode and AccessFirst parity replay

`test/eslint-aria-delta-parity.test.ts` sends the same synthetic ESLint head JSON
through the CleanCode delta comparator and the AccessFirst evidence mapper. The
report has independently labelled head diagnostics, a moved pre-existing finding,
absolute paths under separate checkout roots, a fork using the trusted platform
configuration, an unmapped accessibility rule, a parser failure beside a valid
finding, and a diagnostic without a source location. ESLint is not launched; the
test calls the production JSON normalizer through both existing adapters.

The overlap is checked against labels authored separately from adapter output:
both paths retain each locatable rule ID, repository relative path and line,
including the moved `no-debugger` diagnostic. The mapper keeps the `jsx-a11y/alt-text`
WCAG 1.1.1 attribution and leaves unrecognized rules unmapped with no WCAG claim.
Missing locations and parser errors stay visible as uncertainty in the delta and
make the full mapping report incomplete.

The outputs have different scopes. CleanCode compares before and after findings
on changed files, classifying matched diagnostics as existing and newly introduced
diagnostics as new when an explicit line correspondence supports that
classification. A changed-file declaration alone does not establish that a finding
is new. AccessFirst maps every located diagnostic from the head report; it does not
decide whether a finding is new. Therefore, parity means equality of
the independently labelled located head diagnostics in this replay, not equality
of result categories or an equivalence between a delta and a full report.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/eslint-aria-delta-parity.test.ts --maxWorkers=1 --reporter=verbose
```

This synthetic replay checks normalization and evidence mapping only. It does not
measure ESLint execution, accessibility conformance, fork isolation in a live
runtime, or production review quality.
