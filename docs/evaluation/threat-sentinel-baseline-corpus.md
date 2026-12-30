# ThreatSentinel synthetic baseline corpus v1

The five independently labeled fictional cases in
`fixtures/evaluation/threat-sentinel-baseline-v1/corpus.json` exercise
`runThreatPack` with inert synthetic SARIF documents and fake execution and
ingestion ports. The ingestion stand-in calls `normalizeSarif` on the returned
SARIF bytes so normalization and provenance checks run without executing Semgrep
or Gitleaks. All identifiers, paths, rule IDs and messages are fictional and
benign. Labels are authored directly from the synthetic inputs, not generated
from `runThreatPack` output. Keep case IDs and label meanings stable within
version 1; use a new corpus version for incompatible changes.

Cases cover:

- `mixed-both-tools`: repository configuration with both tools succeeding on a
  mix of changed-line, unchanged-line and unchanged-file entries (2 expected
  changed-line observations).
- `clean-both-tools`: repository configuration with valid empty SARIF reports
  from both tools (0 expected changed-line observations).
- `clean-changed-lines-only`: fork head using platform configuration where the
  only synthetic result falls on an unchanged line (0 expected changed-line
  observations).
- `partial-gitleaks-failed`: fork head using platform configuration where
  Gitleaks fails with `execution_failed` and Semgrep changed-line evidence
  survives (1 expected changed-line observation).
- `missing-report-not-clean`: repository configuration where Gitleaks returns
  empty report bytes, failing with `invalid_report` so the pack status is
  `partial` rather than `complete` and cannot count as a clean scan (0 expected
  changed-line observations).

Run locally from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/threat-sentinel-baseline-corpus.test.ts --maxWorkers=1
```

The test requires all five case IDs with no duplicates and a non-empty corpus.
For each case it runs `runThreatPack`, checks pack status, configuration source,
tool statuses and failure reasons, and filters normalized SARIF results against
`indexChangedLines` / `matchChange`. Observations are matched one to one per
case by tool, rule ID, path, start line and end line; repeated actual
observations cannot consume the same label twice. It reports true positives,
extras (false positives), misses, precision (`TP / (TP + extras)`) and recall
(`TP / (TP + misses)`), returning `null` when a denominator is zero. A missing
required case is rejected, and a changed label demonstrates one extra and one
miss (`precision: 0.5`, `recall: 0.5` on the 2-observation mixed case).

Measured counts on the current corpus: 3 true positives, 0 extras, 0 misses,
precision 1 and recall 1 (across 5 cases, with 1 partial execution failure and
1 missing-report failure).

This measures only offline evidence handling and composition in `runThreatPack`
and `normalizeSarif` on inert synthetic reports. It does not execute Semgrep or
Gitleaks, evaluate a model or the ThreatSentinel specialist, test live services
or GitHub APIs, or establish a quality floor or CI regression gate. Companion
evaluation repository cases, real scanner runs, and owner decisions on the
ThreatSentinel evaluation floor and regression gate remain open.
