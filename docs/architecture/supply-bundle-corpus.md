# SupplyShield snapshot bundle replay corpus v1

`packages/evidence/test/supply-bundle-corpus.test.ts` replays four synthetic cases through the real `runSupplySnapshotBundle` path. Fake tool execution returns inert SARIF bytes, fake ingestion calls the production `normalizeSarif` function, and fake Syft storage returns acknowledgments. The fixture does not run scanners or analyze packages.

Expected observations are authored separately from replay output and identify the tool, repository path, rule, and start line. The corpus includes a clean dependency snapshot, changed dependency files with observations both inside and outside changed lines, a failed scanner report with its successful sibling retained, and a failed Syft acknowledgment alongside valid scanner reports. The observations outside changed lines remain part of the expected set because the runner normalizes the complete report; this corpus does not claim changed-line filtering.

Scoring consumes each actual observation at most once. Remaining actual observations are extras and unmatched expected labels are misses. The unperturbed corpus currently records 5 matches, 0 extras, and 0 misses (precision 1, recall 1). A deliberately changed rule label produces 2 matches, 1 extra, and 1 miss, demonstrating that labels are checked rather than copied from the output.

Bundle completeness is tracked independently from observation scoring. The two partial cases retain their valid observations but are incomplete because one report fails or the Syft acknowledgment does not match. Consequently, an unavailable evidence path cannot be counted as a complete clean result. The corpus sets no evaluation floor and makes no quality or CI policy claim.

Run the focused replay with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/supply-bundle-corpus.test.ts --maxWorkers=1
```

This is synthetic offline coverage of report normalization, partial outcomes, and attribution scoring only. It does not establish scanner correctness, package vulnerability state, actual SBOM contents, live storage, GitHub integration, or an evaluation floor; those remain for the relevant integration and evaluation owners.
