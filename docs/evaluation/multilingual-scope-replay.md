# Multilingual interactive scoping replay

`fixtures/evaluation/multilingual-scope-replay-v1/corpus.json` is a separate,
fictional corpus for an interactive community request service and event check-in
service. Both cases combine the LocaleGuard and AccessFirst interview rubrics. Each
starts with conflicting language answers, then resolves the launch choice in a later
answer. Their accessibility requirements continue to apply in either language and
after switching languages. The original `scoping-v1` fixture remains unchanged.

`packages/evaluation/test/multilingual-scope-replay.test.ts` loads this corpus with
`loadScopingCorpus` and compares two hand-authored, complete replays with
`compareScopingReleases`. The test-only tolerance is zero for each metric. The
baseline covers all six requirements, catches both contradictions, and takes nine
rounds across two cases. The candidate reports the same six expected requirements,
contradictions, and rounds, but misses the first case's requirement coupling the
resolved language choice with consistent flow language. Coverage changes from 6/6
to 5/6 (`1` to `5/6`); contradiction counts remain 2/2 and rounds remain 9/2.
The comparator reports a requirement-coverage regression while the other metrics
remain within tolerance. A loader test also confirms that an answer ID from another
case cannot support a requirement.

These are authored fictional labels, not participant data, a real recording, an
interview run, or release approval. The replays are examples for deterministic
comparison only; they do not establish rubric quality or authorize a release.
