# Framework Parse Attribution Corpus v1

This versioned synthetic corpus measures FrontendForge diagnostic attribution
when ESLint JSON reports mix selected framework rules, unrelated rules, fatal
parser errors, clean files, and findings outside changed lines.

All cases replay offline through `projectFrameworkLintEvidence` without
executing ESLint. Expected labels in `corpus.json` are authored independently
of the implementation.

## Fixed configuration

- **Provenance:** `eslint` `10.0.0`, Tier `0`
- **Selected rule set:** `react/rules-of-hooks`, `react-hooks/exhaustive-deps`
- **Changed lines:** `src/components/Panel.tsx` (`10-12`),
  `src/components/Broken.tsx` (`4-4`), `src/components/Clean.tsx` (`2-6`)

## Labels

Each observation carries an explicit `kind` so parser failures are never mixed
with framework rule hits:

- `diagnostic`: A non-fatal message whose `ruleId` is an exact match for the
  fixed `selectedRuleIds` set. Unrelated rules and lookalikes (such as
  `react/rules-of-hooks-extra`) are excluded.
- `parser_failure`: A fatal ESLint parser error (`status: "error"`,
  `ruleId: null`, `name: "eslint"`). Kept separate from `diagnostics` even when
  it occurs on the same line as a selected rule hit.

Each observation also records exact `status`, `severity`, `path`, `startLine`,
`endLine`, and diff relation `change`:

- `changed_line`: On a line listed in `changedFiles`.
- `changed_file`: Inside a changed file, outside its changed line ranges.
- `unchanged_file`: In a file absent from `changedFiles`.

## Case outcome and scoring

- `determinate`: Included in precision and recall scoring (scored separately for
  `diagnostic` and `parser_failure` labels).
- `unknown`: A changed file failed to parse with no framework rule hits
  reported, so hidden rule violations behind the parse error cannot be
  determined. Unknown cases are checked for exact parser-failure output and
  attribution, then reported separately rather than folded into determinate
  precision and recall.

## Origin attribution

Each case checks exact metadata attribution (`format`, `origin`, `source`,
`evidenceLevel`, `tier`, `tool`, `reportedSuccess`). The pair
`trust-contrast-caller-claimed` and `trust-contrast-executed` replay identical
JSON bytes containing report text that claims execution. Only the caller
boundary's `origin` controls `source` and `evidenceLevel`:

- `caller_claimed` -> `source: "model"`, `evidenceLevel: "model_inferred"`
- `executed` -> `source: "static_tool"`, `evidenceLevel: "static_tool"`

## Local test command

From the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/framework-parse-attribution-corpus.test.ts --maxWorkers=1
```

## Limits

This corpus uses synthetic ESLint JSON reports only. It does not execute
ESLint, modify execution paths, update external evaluation repositories, or set
release thresholds.
