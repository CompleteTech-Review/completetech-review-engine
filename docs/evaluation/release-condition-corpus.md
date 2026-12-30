# Release export condition corpus v1

The synthetic corpus at
`packages/evidence/test/fixtures/evaluation/release-condition-corpus-v1/corpus.json`
replays `compareReleaseExportConditionLoss` against fictional, complete package
inventories. Labels are authored in the fixture independently of the helper and
bind each observation to its diagnostic kind, package, subpath, condition, and
packed target path when the diagnostic supplies one.

Version 1 covers a removed `require` condition where `import` and `require` share a
packed target, a retained condition whose new packed target is absent, the same
subpath in separate packages, an omission already present in base, and a repair of
that omission. The separate `fictional-admin` case is a clean package identity
control for the `fictional-client` condition loss. An unresolved pattern is tracked
as unknown/inconclusive and excluded from clean-case scoring. The helper does not
resolve modules, build packages, publish releases, or establish package provenance.

## Run locally

From the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/release-condition-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Scoring and replay result

Known observations are matched one to one by canonical `(caseId, diagnostic kind,
packageName, subpath, condition, targetPath, side)` identity. This retains target
identity for missing packed artifacts and preexisting omissions. Precision is
`TP / (TP + FP)` and recall is `TP / (TP + FN)`; the test reports both denominators.
The replay has four expected known observations: 4 TP, 0 FP, 0 FN, precision `1`
(`4/4`) and recall `1` (`4/4`). Two complete cases have no observations and are
reported separately as clean controls. One unresolved-pattern case is inconclusive
and kept out of the clean score. A perturbed diagnostic kind produces 1 FP and 1 FN,
demonstrating that the scorer detects both extras and misses.

This replay measures local helper behavior only. It does not measure agent quality,
release correctness, module resolution, or a live package publication. Agent floors
and CI gates are unchanged.
