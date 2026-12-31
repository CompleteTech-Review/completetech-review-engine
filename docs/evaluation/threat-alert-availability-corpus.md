# ThreatSentinel alert availability corpus v1

The eight hand-labeled fictional PR heads in
`fixtures/evaluation/threat-alert-availability-corpus-v1/corpus.json` replay a
sequence of paged local alert observations through `ingestHeadScanningAlerts`
and `projectThreatCiAvailability` together. All installation IDs, repository
IDs, head SHAs, paths, rule IDs and messages are synthetic and benign. Labels
are authored before replay directly from the synthetic inputs, never generated
from the functions under test. Keep case IDs, sequence order and label meanings
stable within version 1; use a new corpus version for incompatible changes.

Cases cover (in sequence order):

- `head-01-later-page-codeql`: page 1 contains an unrelated tool and a stale
  `codeql` instance; page 2 contains a current recognized `codeql` observation
  (`complete`, `available`).
- `head-02-duplicate-delivery-zap`: an identical current `owasp-zap` observation
  is delivered on two pages and deduplicated to one retained alert (`complete`,
  `available`).
- `head-03-correction-clears-prior`: a correction head following
  `head-02-duplicate-delivery-zap` contains only the stale `owasp-zap` alert
  from the prior head (`complete`, `confirmed_absence`). Carrying forward
  `head-02` would produce a false positive; passing `head-02`'s snapshot with
  `head-03`'s scope is also rejected by `projectThreatCiAvailability`.
- `head-04-stale-only-recognized-tools`: only stale `codeql` and `owasp-zap`
  instances from earlier heads appear (`complete`, `confirmed_absence`).
- `head-05-unrelated-tools-only`: current head alerts come only from unrelated
  tools (`bandit`, `custom-linter`) (`complete`, `confirmed_absence`).
- `head-06-complete-empty`: complete empty inventory with zero alerts and
  `next: null` (`complete`, `confirmed_absence`).
- `head-07-interrupted-after-positive`: page 1 contains a current `codeql`
  observation, then page 2 repeats the cursor (`incomplete`, `unknown`).
- `head-08-permission-unavailable`: missing security read permission returns
  `permission_unavailable` with zero source reads (`unknown`).

Run locally from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/threat-alert-availability-corpus.test.ts --maxWorkers=1
```

The suite asserts exact ingestion status, source read count, retained and
recognized alert numbers (for complete snapshots), exact `card` and `summary`
messages, and that raw alert messages never appear in either output. It scores
outcomes one to one (so duplicates cannot consume a label twice) and separates
recognized availability (`available`) from coverage of unknown outcomes
(`unknown`):

- Overall exact classification: 8 true positives, 0 extras, 0 misses, precision
  `1`, recall `1`.
- Recognized availability (`available`): 2 true positives, 0 extras, 0 misses,
  precision `1`, recall `1`.
- Unknown-outcome coverage (`unknown`): 2 true positives, 0 extras, 0 misses,
  precision `1`, recall `1`.

Negative checks prove drift detection:

- Carrying `head-02`'s `available` result onto `head-03-correction-clears-prior`
  yields 1 false positive in recognized availability (`precision: 2/3`,
  `recall: 1`) while unknown-outcome coverage remains `1` / `1`.
- Changing `head-07-interrupted-after-positive`'s label from `unknown` to
  `available` drops overall precision and recall to `7/8`, recognized
  availability recall to `2/3`, and unknown-outcome coverage precision to `0.5`.
- Duplicating an actual head entry adds 1 extra instead of reusing a label.

This measures only offline availability classification across
`ingestHeadScanningAlerts` and `projectThreatCiAvailability` on synthetic
paged observations. It does not run scanners, treat alert presence as finding
correctness, test live GitHub APIs or permissions, add production code changes,
modify external datasets, or set a quality floor or CI regression gate.
Companion evaluation repository cases, real scanner runs, live CodeQL/ZAP
integration tests, and owner decisions on evaluation floors and regression
gates remain open.
