# ESLint unused disable directive evidence

`packages/evidence/src/eslint-unused-disable-evidence.ts` provides an internal
offline normalizer (`normalizeEslintUnusedDisableEvidence`) for caller-verified
ESLint JSON reports in CleanCode.

## Scope

- Reuses `normalizeToolJson` (`eslint-json`) and the existing repository path
  and changed-line helpers in `packages/evidence/src/changed-lines.ts`.
- Classifies non-fatal `ruleId: null` diagnostics that match ESLint's explicit
  unused disable directive messages separately from ordinary rule violations.
- Supports single rules, multiple rules (including Oxford commas), and
  whole-file blanket directives without rule names. Rule names are deduplicated
  and sorted deterministically.
- Keeps fatal parser errors in `parseErrors`, arbitrary non-fatal `ruleId: null`
  messages in `unclassified`, and rule-bearing messages in `ruleViolations`.
- Anchors diagnostics on changed directive lines into `unusedDisableDirectives`.
  Unused directives on unchanged lines, unchanged files, or missing lines are
  placed in `outsidePatch` with an explicit reason (`unchanged_line`,
  `unchanged_file`, or `unmapped_location`).
- Deduplicates identical directive reports and keeps provenance as
  `source: 'static_tool'` and `evidenceLevel: 'static_tool'`.
- Does not execute JavaScript, apply suggested fixes, or load repository
  configuration.

## Focused verification

```sh
pnpm --filter @ctr/evidence exec vitest run test/eslint-unused-disable-evidence.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Limits

This module stays internal to `@ctr/evidence` (not re-exported from
`packages/evidence/src/index.ts`). It does not authenticate tool execution, run
ESLint, compare base and head snapshots, or claim that tests ran.
