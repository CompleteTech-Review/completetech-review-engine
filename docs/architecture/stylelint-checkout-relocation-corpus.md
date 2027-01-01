# Stylelint checkout relocation replay corpus

The offline replay suite is `packages/evidence/test/stylelint-checkout-relocation-corpus.test.ts`.
Run it from the repository root with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/stylelint-checkout-relocation-corpus.test.ts --maxWorkers=1
```

The suite supplies labelled synthetic formatter records directly to
`admitStylelintJson`; it never invokes Stylelint or reads a checkout. Paired
reports use identical basenames in distinct directories and compare a relocated
absolute source against a relative source under another trusted root. The
fixtures repeat a rule at disjoint spans and include a warning whose changed
range meets only its final line. A separate equal-count pair moves its warning
between the two same-basename files.

Expected and admitted findings are compared one to one by normalized repository
path, rule, start and end coordinates, and change attribution. The suite reports
local precision and recall through assertions: the relocation pair is 1.0/1.0,
the equal-count moved-file case is 0.0/0.0 against its labelled expected finding,
and the deliberately wrong-location control produces one false positive and
one false negative (0.0 precision and recall). These are fixture-local scores,
not estimates of real review performance. Ignored members and parse errors are
checked as `incomplete` and `parse_failure` classifications with no diagnostics;
they are excluded from finding precision and recall. Duplicate paths that
normalize to the same repository path must reject the report. A prose canary in
warnings and parse errors must not appear in any admitted output.

This evidence only establishes behavior for these synthetic examples and the
current adapter. It does not establish Stylelint formatter fidelity, behavior
across other versions or path platforms, production prevalence, or binding to
an authorized review snapshot. External evaluation results, score floors, and
release gates are unchanged.
