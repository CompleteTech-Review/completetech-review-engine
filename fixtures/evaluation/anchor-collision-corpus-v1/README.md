# anchor-collision-corpus-v1

Offline versioned fixture corpus for evaluating DocSmith's anchor collision
checker (`analyzeDocAnchorCollisions` in
`packages/evidence/src/doc-anchor-collisions.ts`) on supplied renderer
observations after heading edits.

## Layout

- `corpus.json`: versioned input cases containing only file paths and supplied
  renderer anchor observations (`id`, `line`). Omitting `anchors` represents an
  unavailable or incomplete renderer inventory; `anchors: []` represents a known
  empty inventory.
- `labels.json`: expected collision labels and expected unavailable file paths,
  stored separately from inputs and computed results.

## Replay

Run the evidence corpus test with one worker:

```bash
pnpm --filter @ctr/evidence exec vitest run test/anchor-collision-corpus.test.ts --maxWorkers=1
```

## Cases

| Case ID                                       | Kind               | Scored collisions | Unscored (unavailable) files |
| --------------------------------------------- | ------------------ | ----------------: | ---------------------------: |
| `seeded-same-page-and-cross-page-repeat`      | Seeded defect      |                 2 |                            0 |
| `suffixed-and-duplicate-observations`         | Edge / clean       |                 0 |                            0 |
| `unavailable-inventory-alongside-known-clean` | Unavailable / clean|                 0 |                            1 |
| `corrected-revision`                          | Corrected revision |                 0 |                            0 |
| `clean-heading-rename`                        | Independent clean  |                 0 |                            0 |
| `clean-new-page-reusing-common-headings`      | Independent clean  |                 0 |                            0 |
| `seeded-mixed-collision-and-unavailable`      | Mixed defect       |                 1 |                            1 |

Total: **3** scored collision labels (one per `(caseId, path, id)` with exact
sorted contributing `locations`) and **2** unscored unavailable file entries.

## Scoring rules

- Case IDs in `corpus.json` and `labels.json` must match exactly with no missing
  or repeated IDs.
- Each collision is scored once per `(caseId, path, id, locations)` exact match
  using one-to-one consumption.
- Duplicate actual observations cannot match the same expected label twice; the
  extra observation is counted as a false positive.
- Unavailable files are reported separately as unscored cases and do not affect
  precision or recall denominators.

## Limitations

- All inputs are synthetic, offline, renderer-supplied observations. No slug
  generation rules are derived or tested against a live Markdown renderer.
- This corpus does not test external links, anchor retargeting, prose quality,
  Vale, markdownlint, or full pipeline replay.
- These local results cannot establish an approved DocSmith evaluation floor or
  change the external evaluation gate tracked in `#563` (which depends on
  owner-recorded quality targets in `#413`, replay harness `#409`, and
  specialist inputs `#561` and `#821` in `completetech-review-evals`).
