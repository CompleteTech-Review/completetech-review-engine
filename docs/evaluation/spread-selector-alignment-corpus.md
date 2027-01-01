# Helm spread selector alignment corpus v1

The fictional renders in
`fixtures/evaluation/spread-selector-alignment-corpus-v1/corpus.json` start with
two constraints selecting the same pod template. Changing `app=quill` to
`app=folio` and `lane=amber` to `track=violet` while updating only the zone
selector leaves one conflict at index 1 (`host`) in document 2 of
`templates/press.yaml`. Updating both selectors restores a clean result.
A fourth render repeats the Deployment across four declarations. Three have
stale selectors and one is clean. Reversing template and document order or
workload order preserves the full result.

An independent truth table generates 24 more renders by crossing `In`, `NotIn`,
`Exists` and `DoesNotExist` with a member value, a nonmember value or an absent
key, and a matching or mismatching `matchLabels` condition. The separate `Gt`
case returned one `selector-inconclusive` entry. It counts toward neither the
scores nor the clean controls.

Across 28 scored renders (20 positive, 8 clean), `findHelmPodSpreadSelectorConflicts`
returned 22 true positives, 0 false positives and 0 misses. **Precision was
22/22 = 1 and recall was 22/22 = 1.** Each prediction consumes one exact label
by chart, revision, workload, template path, document index, constraint index,
topology key, code and evidence level. Changing only the expected partial rename
index from 1 to 0 produced one false positive and one miss, reducing both scores
to 21/22.

Run from the repository root with Node 24 and installed dependencies.

```sh
pnpm --filter @ctr/evidence exec vitest run test/spread-selector-alignment-corpus.test.ts --maxWorkers=1
```

This offline replay checks normalized `static_tool` evidence only. It runs no
Helm or cluster operations, predicts no scheduling outcome and sets no agent
quality floor or release gate.
