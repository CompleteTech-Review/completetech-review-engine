# Threat pack multi-run SARIF corpus

`packages/evidence/test/threat-pack-multirun-corpus.test.ts` replays the
fictional, hand-labeled cases in
`fixtures/evaluation/threat-pack-multirun-corpus-v1.json` through
`runThreatPack`, the tool-pack runner, and the real `normalizeSarif` function.
Execution and ingestion use local doubles; no scanner binaries or live systems
are involved.

The valid artifact has an empty first run and findings in its last run. It
repeats rule IDs at distinct paths and covers all four normalized severities.
Additional cases put a driver version mismatch, unsupported repository path,
and a cumulative count above `SARIF_MAX_RESULTS` after an initially valid run.
Each rejected artifact produces a failed tool report and zero persisted
normalized evidence for that tool. A valid sibling is still normalized,
retained, and scored in every partial result. The test also checks that fork
cases select platform configuration and that accepted evidence carries trusted
`static_tool` provenance.

Across all usable tool artifacts, the exact hand-labeled score is 10 true
positives, zero extras, zero misses, precision 1, and recall 1. This is an
offline normalizer and orchestration result. It does not measure scanner
accuracy, live repository behavior, sandbox isolation, or a per-agent
production evaluation floor; those require the relevant owner-run harness and
tool infrastructure.
