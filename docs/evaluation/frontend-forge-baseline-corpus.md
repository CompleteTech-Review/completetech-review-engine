# FrontendForge deterministic baseline corpus v1

This local synthetic corpus evaluates `projectFrameworkLintEvidence` with ESLint
JSON reports and changed-file coordinates. It includes selected framework rules,
a lookalike plugin rule, unrelated diagnostics, parser errors, a corrected report,
and a clean head. Selected findings are independently labeled by exact rule ID,
source path, and line; parser errors have separate labels. The `react/hooks-extra`
and `@lookalike/jsx-a11y/alt-text` lookalikes do not match the selected literal IDs.
No framework package is installed and no plugin is executed.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/frontend-forge-baseline-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The harness requires every case ID and compares each report’s diagnostic labels
one to one, so missing cases, extra findings, and misses fail. It also compares
parser errors separately. Across the four labeled selected-rule findings, the
current helper returns 4 true positives, 0 extras, and 0 misses: precision 1 and
recall 1. Moving a label to another source line is asserted to produce one extra
and one miss (precision and recall 0.75). A caller-claimed report is asserted to
remain model-inferred evidence rather than tool-executed evidence.

These counts cover only seven small deterministic synthetic reports and the local
projection helper. They do not measure real ESLint execution, extraction, model
review, a full FrontendForge run, or production quality. No quality floor or CI
policy is set here. The companion evaluation repository, live pipeline replay,
owner decision on a per-agent floor, and regression gate remain open.
