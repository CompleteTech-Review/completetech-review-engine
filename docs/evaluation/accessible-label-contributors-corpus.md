# Accessible label contributors corpus v1

`fixtures/evaluation/accessible-label-contributors-v1/corpus.json` is a synthetic
offline evaluation of two separate helpers. `compareAriaLabelTargetTextLoss`
compares caller supplied text-alternative observations for `aria-labelledby`
contributors. `evaluateAriaProgressbarNameLoss` compares independently supplied
progressbar accessible-name observations. The corpus does not infer one helper's
result from the other: referenced text can be lost while a different naming
source, such as `aria-label`, keeps the control's name resolved.

The five cases cover a multi-target label with a surviving contributor, all
contributors becoming empty, the same ID in distinct tree scopes, referenced
text loss with another name source surviving, and unknown or missing evidence.
Expected text-loss labels identify the exact owner document, tree scope and
source location, deduplicated reference IDs, and every contributing target's
before and after locations. Expected name-loss labels identify the exact
progressbar and baseline/current locations, loss reason, missing target IDs,
and target count. Labels are authored in the fixture independently of helper
output.

The Vitest replay invokes both production comparison helpers and matches
projected findings one to one by canonical exact equality. Duplicate actual
labels can match only one expected label; mismatched owner or target locations
count as one extra and one miss. Across the four confirmed findings (three
referenced-text losses and one progressbar name loss), precision is 1.00 and
recall is 1.00. The multi-target surviving-contributor case has zero finding
false positives. Unknown contributor text produces an uncertainty, an omitted
after text observation produces `text_unavailable`, an indeterminate progressbar
name stays inconclusive, and a progressbar without supplied naming evidence
produces no name-loss finding.

## Local command

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/accessible-label-contributors-corpus.test.ts --maxWorkers=1
```

## Scope and limitations

This small synthetic corpus measures only these offline helpers and the
caller-normalized observations encoded here. It does not compute accessible
names, run a browser or checker, establish runtime behavior, verify observation
provenance or extraction completeness, establish WCAG conformance, or set an
owner-approved evaluation floor. The surviving `aria-label` is represented by
an independent resolved name observation; the corpus does not implement the
accessible-name computation precedence rules. No production code, companion
repository, or approved floor is changed.
